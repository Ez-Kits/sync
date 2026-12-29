import EzSyncFFI
import Foundation

/// Where a client syncs: a ``DurableObject``, or your own server through a ``SyncAdapter``. There
/// is no other kind.
public protocol SyncServer: Sendable {
    /// The types of the collections it syncs; `nil` for every one that no other server of the
    /// client lists.
    var collections: [any SyncRecord.Type]? { get }
}

/// The Durable Object to sync with (`@ez-kits/sync-durable-object/server`).
public struct DurableObject: SyncServer {
    public let collections: [any SyncRecord.Type]?
    let url: URL
    let token: @Sendable () async throws -> String

    /// - Parameters:
    ///   - url: The URL of your sync route, such as `https://app.example.com/api/sync`.
    ///   - collections: The types of the collections it syncs; `nil` for every one that no other
    ///     server of the client lists.
    ///   - token: Gets a token that your server checks. It runs on every connect, and when the
    ///     server wants a new token. If it throws, the client tries again later.
    public init(
        url: URL,
        collections: [any SyncRecord.Type]? = nil,
        token: @escaping @Sendable () async throws -> String
    ) {
        self.url = url
        self.collections = collections
        self.token = token
    }
}

/// Syncs with a server of your own. The client calls it while it syncs, and keeps the order, the
/// retries and the conflicts for you.
public protocol SyncAdapter: SyncServer {
    /// Whether your server keeps a revision of each record, one higher with every write, and
    /// refuses a write whose ``PendingWrite/rev`` is not the next one. Conflicts are then found
    /// exactly. The default is `false`.
    var keepsRevisions: Bool { get }

    /// Bring the server's changes to the device with ``PullStream/commit(_:checkpoints:)``, for as
    /// long as there may be more. Its task is cancelled when the client pauses, so stop your
    /// listeners then.
    ///
    /// Returning means that everything was delivered, and nothing more comes until the client
    /// starts again. If it throws, it runs again later, from the last saved checkpoints.
    func pull(_ stream: PullStream) async throws

    /// Send the writes to your server, in their order. Returning means that the server saved all
    /// of them.
    ///
    /// Throw ``PushError/rejected(reason:)`` when the server will never take a write, and
    /// ``PushError/conflict(_:)`` when another device changed a record first. After any other error
    /// the writes are sent again later, so your server may get one twice.
    func push(_ batch: PushBatch) async throws
}

extension SyncAdapter {
    public var collections: [any SyncRecord.Type]? { nil }
    public var keepsRevisions: Bool { false }
}

/// Why ``SyncAdapter/push(_:)`` should not send the same writes again.
public enum PushError: Error {
    /// The server refused writes for good. The client finds out which, and sets those aside.
    case rejected(reason: String)
    /// Another device changed records first, on a server that keeps revisions. Give what the
    /// server has now, each with its `rev`.
    case conflict([RemoteChange])
}

/// A row or a deletion from your server.
public struct RemoteChange: Sendable {
    private enum Kind { case save, delete }

    private let kind: Kind
    private let collection: String
    private let json: String
    private let rev: Int?

    /// The record has this value now. Give `rev` if the server keeps revisions.
    public static func save<Record: SyncRecord>(_ row: Record, rev: Int? = nil) throws -> RemoteChange {
        try save(in: Record.collectionName, json: RowCoder.encode(row), rev: rev)
    }

    /// The record has these fields now: a JSON object, with the key's. Fields left out keep their
    /// value.
    public static func save(in collection: String, json: String, rev: Int? = nil) -> RemoteChange {
        RemoteChange(kind: .save, collection: collection, json: json, rev: rev)
    }

    /// The record with this key is gone. A composite key is a value with its fields.
    public static func delete<Record: SyncRecord>(
        _ type: Record.Type, key: some Encodable, rev: Int? = nil
    ) throws -> RemoteChange {
        try delete(in: type.collectionName, key: key, rev: rev)
    }

    /// The record with this key is gone. A composite key is a value with its fields.
    public static func delete(in collection: String, key: some Encodable, rev: Int? = nil) throws -> RemoteChange {
        RemoteChange(kind: .delete, collection: collection, json: try RowCoder.encode(key), rev: rev)
    }

    var change: EzSyncFFI.ServerChange {
        let rev = rev.map { UInt64($0) }
        return switch kind {
        case .save: .save(collection: collection, row: json, rev: rev)
        case .delete: .delete(collection: collection, key: json, rev: rev)
        }
    }
}

/// Where ``SyncAdapter/pull(_:)`` delivers. Use it from any thread.
public struct PullStream: Sendable {
    private let stream: EzSyncFFI.PullStream

    /// The names of the collections to pull.
    public let collections: [String]

    /// Where the last pull stopped, by collection name, as you gave it to
    /// ``commit(_:checkpoints:)``. A collection that was never pulled has none: bring everything.
    public let checkpoints: [String: String]

    init(_ stream: EzSyncFFI.PullStream) {
        self.stream = stream
        collections = stream.collections()
        checkpoints = Dictionary(stream.checkpoints().map { ($0.collection, $0.value) }) { $1 }
    }

    /// Save changes, and with them how far the pull came: both, or neither.
    ///
    /// - Parameter checkpoints: Any text that tells your server where to go on, by collection name.
    public func commit(_ changes: [RemoteChange], checkpoints: [String: String] = [:]) throws {
        try send(changes, checkpoints.map { .init(collection: $0.key, value: $0.value) }, preview: false)
    }

    /// Save the first rows of a collection, so that the app has something to show before the whole
    /// pull is here. The pull has to bring them again.
    public func preview(_ collection: String, _ changes: [RemoteChange]) throws {
        try send(changes, [], preview: true)
        stream.previewed(collection: collection, hasData: !changes.isEmpty)
    }

    private func send(_ changes: [RemoteChange], _ checkpoints: [EzSyncFFI.Checkpoint], preview: Bool) throws {
        do {
            try stream.commit(changes: changes.map(\.change), checkpoints: checkpoints, preview: preview)
        } catch EzSyncFFI.SyncError.Failed(let reason) {
            throw SyncError(message: reason)
        }
    }

    /// Everything the server has now was delivered, for these collections or for all. Call it when
    /// ``SyncAdapter/pull(_:)`` goes on to wait for more. Returning from it says the same.
    public func caughtUp(_ collections: [String]? = nil) { stream.caughtUp(collections: collections) }

    /// How many changes this pull of a collection brings, for a progress bar.
    public func count(_ collection: String, total: Int) {
        stream.count(collection: collection, total: UInt64(total))
    }

    /// End the pull, to be started again later. For a listener's callback, which cannot throw.
    public func fail(_ error: any Error) { stream.fail(reason: toEngineReason(error)) }
}

/// Writes for your server, in the order they were made.
public struct PushBatch: Sendable {
    private let batch: EzSyncFFI.PushBatch

    /// The id of this device's database: the same on every push.
    public let clientID: String

    /// The writes.
    public let writes: [PendingWrite]

    init(_ batch: EzSyncFFI.PushBatch) {
        self.batch = batch
        clientID = batch.clientId()
        writes = batch.writes().map(PendingWrite.init)
    }

    /// The server saved these writes. Only needed when you send a batch in parts: if a later part
    /// fails, these are not sent again.
    public func accept(_ writes: [PendingWrite]) async throws {
        try await fromEngine { try await batch.accept(ids: writes.map(\.id)) }
    }
}

/// A write for your server.
public struct PendingWrite: Equatable, Sendable {
    /// Its id, the same each time it is sent. A server can use it to skip one it already saved.
    public let id: String
    /// The collection's name.
    public let collection: String
    /// What it does.
    public let kind: ChangeKind
    /// The key as text, or a JSON array of a composite key's values.
    public let recordID: String
    /// The key as JSON: a value, or an object of a composite key's fields.
    public let keyJSON: String
    /// The fields to write as JSON; `nil` for a delete. An update may have only some fields.
    public let json: String?
    /// The record's next revision, if the server keeps them (``SyncAdapter/keepsRevisions``).
    public let rev: Int?

    init(_ write: EzSyncFFI.PendingWrite) {
        id = write.id
        collection = write.collection
        kind = ChangeKind(write.kind)
        recordID = write.recordId
        keyJSON = write.key
        json = write.row
        rev = write.rev.map { Int($0) }
    }
}

extension SyncServer {
    func toEngine() throws -> EzSyncFFI.Server {
        let names = collections?.map { $0.collectionName }
        switch self {
        case let server as DurableObject:
            return .durableObject(collections: names, url: server.url.absoluteString, tokens: EngineTokens(server))
        case let adapter as any SyncAdapter:
            return .custom(
                collections: names, keepsRevisions: adapter.keepsRevisions, adapter: EngineAdapter(adapter))
        default:
            throw SyncError(message: "ez_sync: a server has to be a DurableObject or a SyncAdapter")
        }
    }
}

private final class EngineTokens: EzSyncFFI.TokenProvider {
    private let server: DurableObject

    init(_ server: DurableObject) { self.server = server }

    func token() async throws -> String {
        do { return try await server.token() } catch { throw toEngineError(error) }
    }
}

private final class EngineAdapter: EzSyncFFI.SyncAdapter {
    private let adapter: any SyncAdapter

    init(_ adapter: any SyncAdapter) { self.adapter = adapter }

    func pull(stream: EzSyncFFI.PullStream) async throws {
        do { try await adapter.pull(PullStream(stream)) } catch { throw toEngineError(error) }
    }

    func push(batch: EzSyncFFI.PushBatch) async throws {
        do {
            try await adapter.push(PushBatch(batch))
        } catch PushError.rejected(let reason) {
            throw EzSyncFFI.PushFailure.Rejected(reason: reason)
        } catch PushError.conflict(let records) {
            throw EzSyncFFI.PushFailure.Conflict(records: records.map(\.change))
        } catch {
            throw EzSyncFFI.PushFailure.Failed(reason: toEngineReason(error))
        }
    }
}

/// Runs a call of the engine, with its errors as the app knows them.
func fromEngine<Result>(_ call: () async throws -> Result) async throws -> Result {
    do {
        return try await call()
    } catch EzSyncFFI.SyncError.Failed(let reason) {
        throw SyncError(message: reason)
    }
}

/// An error of the app's code, as the engine knows it.
func toEngineError(_ error: any Error) -> EzSyncFFI.SyncError { .Failed(reason: toEngineReason(error)) }

func toEngineReason(_ error: any Error) -> String {
    (error as? LocalizedError)?.errorDescription ?? String(describing: error)
}
