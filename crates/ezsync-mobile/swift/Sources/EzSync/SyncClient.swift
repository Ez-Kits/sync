import EzSyncFFI
import Foundation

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
    ///   - collections: The types of the client's collections.
    ///   - servers: Where to sync. A collection that none of them syncs stays on the device.
    ///   - resolver: Decides what happens when the server changed a record that also has local
    ///     writes. Without one, local writes win. It runs while the database is locked: return
    ///     quickly, and do not use the client in it. If it throws, the server's changes are tried
    ///     again later.
    ///   - migrations: SQL that creates and changes your tables. Each runs once per database, in
    ///     this order. Add new ones at the end, and never change one that users already ran.
    public static func open(
        _ storage: Storage,
        collections: [any SyncRecord.Type],
        migrations: [String] = [],
        servers: [any SyncServer] = [],
        resolver: (@Sendable (Conflict) throws -> Resolution)? = nil
    ) async throws -> SyncClient {
        try await open(
            path: try storage.path(), migrations: migrations, database: nil, collections: collections,
            servers: servers, resolver: resolver)
    }

    /// Open a client that keeps its data in your app's own database. It does not sync until
    /// ``start()``.
    ///
    /// - Parameters:
    ///   - database: Your database. Its tables have to be there already.
    ///   - collections: The types of the client's collections, each with its ``SyncRecord/table``.
    ///   - servers: Where to sync. A collection that none of them syncs stays on the device.
    ///   - resolver: Decides conflicts, as in the other `open`.
    public static func open(
        _ database: any DatabaseAdapter,
        collections: [any SyncRecord.Type],
        servers: [any SyncServer] = [],
        resolver: (@Sendable (Conflict) throws -> Resolution)? = nil
    ) async throws -> SyncClient {
        try await open(
            path: nil, migrations: [], database: database, collections: collections, servers: servers,
            resolver: resolver)
    }

    private static func open(
        path: String?,
        migrations: [String],
        database: (any DatabaseAdapter)?,
        collections: [any SyncRecord.Type],
        servers: [any SyncServer],
        resolver: (@Sendable (Conflict) throws -> Resolution)?
    ) async throws -> SyncClient {
        let state = State(collections: collections.map { $0.collectionName })
        let config = EzSyncFFI.EngineConfig(
            path: path,
            collections: collections.map {
                .init(name: $0.collectionName, key: $0.primaryKey, table: $0.table?.config)
            },
            migrations: migrations)
        let engineServers = try servers.map { try $0.toEngine() }
        let engine = try await fromEngine {
            try await openEngine(
                config: config, listener: state, resolver: resolver.map(Resolver.init), servers: engineServers,
                database: database.map(EngineDatabase.init))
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

    /// Every row of a collection, in the order of their keys.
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

    /// Run a `SELECT` on the tables of the client's database, and read each row as a `Row` by the
    /// names of its columns. Arguments are strings, numbers, booleans, dates or `nil`.
    ///
    /// ```swift
    /// let open = try await client.query(Todo.self, "SELECT * FROM todos WHERE done = ? ORDER BY title", [false])
    /// ```
    ///
    /// With a ``DatabaseAdapter``, read your database with its own library instead.
    public func query<Row: Decodable>(
        _ type: Row.Type, _ sql: String, _ arguments: [(any Encodable)?] = []
    ) async throws -> [Row] {
        let values = try arguments.map { value in try value.map { try RowCoder.encode($0) } ?? "null" }
        let list = "[\(values.joined(separator: ","))]"
        let json = try await fromEngine { try await engine.query(sql: sql, arguments: list) }
        return try RowCoder.decode([Row].self, from: json)
    }

    /// The result of `query` now, and again after each change to one of the collections, from this
    /// app or from the server. List every collection that the query reads; none means all of them. A
    /// result equal to the one before is left out, if it is `Equatable`.
    ///
    /// ```swift
    /// client.liveQuery([Todo.self]) { client in
    ///     try await client.query(Todo.self, "SELECT * FROM todos WHERE done = ?", [false])
    /// }
    /// ```
    ///
    /// It ends with an error if `query` throws.
    public func liveQuery<Output: Sendable>(
        _ collections: [any SyncRecord.Type] = [],
        query: @escaping @Sendable (SyncClient) async throws -> Output
    ) -> AsyncThrowingStream<Output, Error> {
        state.changes(ofAny: collections.map { $0.collectionName }).read { [self] in
            let output = try await query(self)
            return (Compared(output), { output })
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

/// Compares results that may be `Equatable`; others are never equal.
private struct Compared<Value: Sendable>: Equatable, Sendable {
    let value: Value

    init(_ value: Value) { self.value = value }

    static func == (left: Self, right: Self) -> Bool {
        func isEqual<Known: Equatable>(_ known: Known) -> Bool { known == right.value as? Known }
        guard let known = left.value as? any Equatable else { return false }
        return isEqual(known)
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
            throw toEngineError(error)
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

    /// A signal now, and after each change to one of these collections; to any without a name.
    func changes(ofAny names: [String]) -> AsyncStream<Void> {
        let signals = names.isEmpty ? Array(rows.values) : Set(names).compactMap { rows[$0] }
        return AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            continuation.yield(())
            let stops = signals.map { $0.add(continuation) }
            continuation.onTermination = { _ in stops.forEach { $0() } }
        }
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
