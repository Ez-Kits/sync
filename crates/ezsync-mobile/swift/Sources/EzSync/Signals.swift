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
            let id = UUID()
            if let first { continuation.yield(first) }
            continuation.onTermination = { [weak self] _ in self?.remove(id) }
            lock.lock()
            let finished = isFinished
            if !finished { listeners[id] = continuation }
            lock.unlock()
            if finished { continuation.finish() }
        }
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
