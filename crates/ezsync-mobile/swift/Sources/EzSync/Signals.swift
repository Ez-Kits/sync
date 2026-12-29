import Foundation

/// Gives each value to everyone who listens.
final class Signals<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var listeners: [UUID: AsyncStream<Value>.Continuation] = [:]
    private var isFinished = false

    /// The values from now on, starting with `first`. A slow listener misses the oldest beyond
    /// `limit`.
    func listen(first: Value? = nil, limit: Int) -> AsyncStream<Value> {
        AsyncStream(bufferingPolicy: .bufferingNewest(limit)) { continuation in
            if let first { continuation.yield(first) }
            let stop = add(continuation)
            continuation.onTermination = { _ in stop() }
        }
    }

    /// Give a stream the values from now on, until the returned function is called.
    func add(_ continuation: AsyncStream<Value>.Continuation) -> @Sendable () -> Void {
        let id = UUID()
        lock.lock()
        let finished = isFinished
        if !finished { listeners[id] = continuation }
        lock.unlock()
        if finished { continuation.finish() }
        return { [weak self] in self?.remove(id) }
    }

    func send(_ value: Value) {
        for listener in current() { listener.yield(value) }
    }

    func finish() {
        lock.lock()
        isFinished = true
        lock.unlock()
        for listener in current() { listener.finish() }
    }

    private func current() -> [AsyncStream<Value>.Continuation] {
        lock.lock()
        defer { lock.unlock() }
        return Array(listeners.values)
    }

    private func remove(_ id: UUID) {
        lock.lock()
        defer { lock.unlock() }
        listeners[id] = nil
    }
}

extension AsyncStream where Element: Sendable {
    /// Reads something after each signal, leaving out a result equal to the one before.
    func read<Output: Sendable, Mark: Equatable & Sendable>(
        _ read: @escaping @Sendable () async throws -> (mark: Mark, output: () throws -> Output)
    ) -> AsyncThrowingStream<Output, Error> {
        AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            let task = Task {
                var last: Mark?
                do {
                    for await _ in self {
                        let (mark, output) = try await read()
                        if mark != last { continuation.yield(try output()) }
                        last = mark
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
