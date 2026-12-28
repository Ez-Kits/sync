import EzSyncFFI
import Foundation

/// The Durable Object to sync with (`@ez-kits/sync-durable-object/server`).
public struct DurableObject: Sendable {
    let url: URL
    let token: @Sendable () async throws -> String

    /// - Parameters:
    ///   - url: The URL of your sync route, such as `https://app.example.com/api/sync`.
    ///   - token: Gets a token that your server checks. It runs on every connect, and when the
    ///     server wants a new token. If it throws, the client tries again later.
    public init(url: URL, token: @escaping @Sendable () async throws -> String) {
        self.url = url
        self.token = token
    }
}

/// Where a client keeps its data.
public enum Storage: Sendable {
    /// A file with this name in the app's Application Support folder, such as `todos.db`.
    case file(String)
    /// A file at this place.
    case url(URL)
    /// Nowhere: the data is gone when the client is. For tests and previews.
    case memory

    func path() throws -> String? {
        switch self {
        case .memory: return nil
        case .url(let url): return url.path
        case .file(let name):
            let folder = try FileManager.default.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            return folder.appendingPathComponent(name).path
        }
    }
}

/// A database of synced collections. Writes are saved on the device right away and sent to the
/// server when it can be reached, also after the app was closed in between.
///
/// Open one client per database file and keep it as long as the app runs.
public final class SyncClient: Sendable {
    private let engine: EzSyncFFI.Engine
    private let state: State

    private init(engine: EzSyncFFI.Engine, state: State) {
        self.engine = engine
        self.state = state
    }

    /// Open a client. It does not sync until ``start()``.
    ///
    /// - Parameters:
    ///   - storage: Where to keep the data.
    ///   - collections: The types of the collections to sync.
    ///   - server: Where to sync; `nil` only stores the data on the device.
    ///   - resolver: Decides what happens when the server changed a record that also has local
    ///     writes. Without one, local writes win. It runs while the database is locked: return
    ///     quickly, and do not use the client in it. If it throws, the server's changes are tried
    ///     again later.
    public static func open(
        _ storage: Storage,
        collections: [any SyncRecord.Type],
        server: DurableObject? = nil,
        resolver: (@Sendable (Conflict) throws -> Resolution)? = nil
    ) async throws -> SyncClient {
        let state = State(collections: collections.map { $0.collectionName })
        let config = EzSyncFFI.EngineConfig(
            path: try storage.path(),
            collections: collections.map { .init(name: $0.collectionName, key: $0.primaryKey) },
            url: server?.url.absoluteString)
        let engine = try await fromEngine {
            try await openEngine(
                config: config, listener: state, resolver: resolver.map(Resolver.init), tokens: server.map(Tokens.init))
        }
        // Later states arrive as events, none before `start()`.
        for name in Set(collections.map({ $0.collectionName })) {
            if let pull = try await fromEngine({ try await engine.pullState(collection: name) }) {
                state.pulled(name, PullState(pull))
            }
        }
        return SyncClient(engine: engine, state: state)
    }

    // MARK: Syncing

    /// Start syncing, or go on after ``pause()``.
    public func start() { engine.start() }

    /// Stop syncing. The app can still read and write; the writes are sent after the next
    /// ``start()``.
    public func pause() { engine.pause() }

    /// Try to send waiting writes now, such as when the network is back.
    public func pushNow() { engine.pushNow() }

    /// Stop syncing and close the database. The client cannot be used after this.
    public func close() async {
        await engine.shutdown()
        state.finish()
    }

    /// What the client does and sees from now on. A slow reader misses the oldest events.
    public var events: AsyncStream<SyncEvent> { state.events.listen(limit: 256) }

    /// How far a collection's download is, now and after each change.
    public func pullState<Record: SyncRecord>(of type: Record.Type) -> AsyncStream<PullState> {
        state.pullStates(of: type.collectionName)
    }

    // MARK: Writing

    /// Insert a new row.
    public func insert(_ row: some SyncRecord) async throws { try await write { try $0.insert(row) } }

    /// Save a new value of a row.
    public func update(_ row: some SyncRecord) async throws { try await write { try $0.update(row) } }

    /// Change some fields of a row. `fields` needs the key's fields too.
    public func update<Record: SyncRecord>(_ type: Record.Type, fields: some Encodable) async throws {
        let write = EzSyncFFI.Write.update(collection: type.collectionName, row: try RowCoder.encode(fields))
        try await fromEngine { try await engine.write(writes: [write]) }
    }

    /// Delete a row.
    public func delete(_ row: some SyncRecord) async throws { try await write { try $0.delete(row) } }

    /// Delete the row with this key, or do nothing if there is none. A composite key is a value
    /// with its fields.
    public func delete<Record: SyncRecord>(_ type: Record.Type, key: some Encodable) async throws {
        let write = EzSyncFFI.Write.delete(collection: type.collectionName, key: try RowCoder.encode(key))
        try await fromEngine { try await engine.write(writes: [write]) }
    }

    /// Save several writes at once: all of them, or none if one fails.
    ///
    /// ```swift
    /// try await client.write {
    ///     try $0.insert(list)
    ///     try $0.delete(oldTodo)
    /// }
    /// ```
    public func write(_ collect: (inout Writes) throws -> Void) async throws {
        var writes = Writes()
        try collect(&writes)
        let list = writes.list
        try await fromEngine { try await engine.write(writes: list) }
    }

    /// Collects the writes of ``SyncClient/write(_:)``.
    public struct Writes {
        fileprivate var list: [EzSyncFFI.Write] = []

        /// Insert a new row.
        public mutating func insert<Record: SyncRecord>(_ row: Record) throws {
            list.append(.insert(collection: Record.collectionName, row: try RowCoder.encode(row)))
        }

        /// Save a new value of a row.
        public mutating func update<Record: SyncRecord>(_ row: Record) throws {
            list.append(.update(collection: Record.collectionName, row: try RowCoder.encode(row)))
        }

        /// Delete a row.
        public mutating func delete<Record: SyncRecord>(_ row: Record) throws {
            list.append(.deleteRow(collection: Record.collectionName, row: try RowCoder.encode(row)))
        }
    }

    // MARK: Reading

    /// The row with this key. A composite key is a value with its fields.
    public func get<Record: SyncRecord>(_ type: Record.Type, key: some Encodable) async throws -> Record? {
        try await json(type, key: try RowCoder.encode(key)).map { try RowCoder.decode(type, from: $0) }
    }

    /// Every row of a collection, in the order of their keys as text.
    public func all<Record: SyncRecord>(_ type: Record.Type) async throws -> [Record] {
        try RowCoder.decode([Record].self, from: try await json(type))
    }

    /// Every row now, and again after each change, from this app or from the server.
    public func observe<Record: SyncRecord>(_ type: Record.Type) -> AsyncThrowingStream<[Record], Error> {
        state.changes(of: type.collectionName).read { [self] in
            let json = try await json(type)
            return (json, { try RowCoder.decode([Record].self, from: json) })
        }
    }

    /// The row with this key now, and again after each change; `nil` while there is none.
    public func observe<Record: SyncRecord>(
        _ type: Record.Type, key: some Encodable & Sendable
    ) -> AsyncThrowingStream<Record?, Error> {
        state.changes(of: type.collectionName).read { [self] in
            let json = try await json(type, key: try RowCoder.encode(key))
            // Told apart from nothing read yet: the first `nil` is news too.
            return (json ?? "", { try json.map { try RowCoder.decode(type, from: $0) } })
        }
    }

    private func json<Record: SyncRecord>(_ type: Record.Type) async throws -> String {
        try await fromEngine { try await engine.all(collection: type.collectionName) }
    }

    private func json<Record: SyncRecord>(_ type: Record.Type, key: String) async throws -> String? {
        try await fromEngine { try await engine.get(collection: type.collectionName, key: key) }
    }

    // MARK: Waiting and refused writes

    /// How many writes the server has not taken yet, now and after each change. Those it refused
    /// count too.
    public var pendingWrites: AsyncThrowingStream<Int, Error> {
        state.outbox.listen(first: (), limit: 1).read { [self] in
            let count = try await fromEngine { Int(try await engine.pendingCount()) }
            return (count, { count })
        }
    }

    /// The ids of the writes the server refused since the client was opened.
    public func rejectedWrites() async throws -> [String] {
        try await fromEngine { try await engine.rejectedIds() }
    }

    /// Send the refused writes again now, such as after the user signed in.
    public func retryRejected() { engine.retryRejected() }

    /// Drop a refused write, so that it is not sent again. The local row keeps its value.
    public func discard(_ writeID: String) async throws {
        try await fromEngine { try await engine.discard(writeId: writeID) }
    }
}

/// Runs a call of the engine, with its errors as the app knows them.
private func fromEngine<Result>(_ call: () async throws -> Result) async throws -> Result {
    do {
        return try await call()
    } catch EzSyncFFI.SyncError.Failed(let reason) {
        throw SyncError(message: reason)
    }
}

/// Runs the app's code for the engine, with its errors as the engine knows them.
private func toEngine(_ error: any Error) -> EzSyncFFI.SyncError {
    .Failed(reason: (error as? LocalizedError)?.errorDescription ?? String(describing: error))
}

private final class Tokens: EzSyncFFI.TokenProvider {
    private let server: DurableObject

    init(_ server: DurableObject) { self.server = server }

    func token() async throws -> String {
        do { return try await server.token() } catch { throw toEngine(error) }
    }
}

private final class Resolver: EzSyncFFI.ConflictResolver {
    private let decide: @Sendable (Conflict) throws -> Resolution

    init(_ decide: @escaping @Sendable (Conflict) throws -> Resolution) { self.decide = decide }

    func resolve(conflict: EzSyncFFI.Conflict) throws -> EzSyncFFI.Resolution {
        do {
            switch try decide(Conflict(remote: Change(conflict.remote), localJSON: conflict.local)) {
            case .local: return .local
            case .remote: return .remote
            case .merge(let row): return .merge(row: try RowCoder.encode(row))
            }
        } catch {
            throw toEngine(error)
        }
    }
}

/// What the engine reports, for the app's streams.
private final class State: EzSyncFFI.EventListener, @unchecked Sendable {
    let events = Signals<SyncEvent>()
    /// A signal after each change to the outbox.
    let outbox = Signals<Void>()
    /// A signal after each change to a collection's rows.
    private let rows: [String: Signals<Void>]
    private let pulls: [String: Signals<PullState>]
    private let lock = NSLock()
    private var lastPull: [String: PullState] = [:]

    init(collections: [String]) {
        rows = Dictionary(uniqueKeysWithValues: Set(collections).map { ($0, Signals()) })
        pulls = Dictionary(uniqueKeysWithValues: Set(collections).map { ($0, Signals()) })
    }

    func changes(of collection: String) -> AsyncStream<Void> {
        (rows[collection] ?? Signals()).listen(first: (), limit: 1)
    }

    func pullStates(of collection: String) -> AsyncStream<PullState> {
        lock.lock()
        defer { lock.unlock() }
        return (pulls[collection] ?? Signals()).listen(first: lastPull[collection] ?? PullState(), limit: 1)
    }

    func pulled(_ collection: String, _ state: PullState) {
        lock.lock()
        defer { lock.unlock() }
        lastPull[collection] = state
        pulls[collection]?.send(state)
    }

    func finish() {
        events.finish()
        outbox.finish()
        rows.values.forEach { $0.finish() }
        pulls.values.forEach { $0.finish() }
    }

    func onEvent(event: EzSyncFFI.EngineEvent) {
        switch event {
        case .localChanges(let changes):
            changed(changes)
            outbox.send(())
            events.send(.localChanges(changes.map { Change($0) }))
        case .remoteChanges(let changes):
            changed(changes)
            events.send(.remoteChanges(changes.map { Change($0) }))
        case .synced:
            events.send(.synced)
        case .failed(let reason):
            events.send(.failed(reason: reason))
        case .writeRejected(let id, let collection, let reason):
            outbox.send(())
            events.send(.writeRejected(writeID: id, collection: collection, reason: reason))
        case .outboxChanged:
            outbox.send(())
        case .pullProgress(let collection, let state):
            pulled(collection, PullState(state))
        case .missed:
            rows.values.forEach { $0.send(()) }
            outbox.send(())
        }
    }

    private func changed(_ changes: [EzSyncFFI.Change]) {
        for collection in Set(changes.map(\.collection)) { rows[collection]?.send(()) }
    }
}
