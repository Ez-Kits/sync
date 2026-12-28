import EzSyncFFI
import Foundation

/// What a change does to its record.
public enum ChangeKind: Sendable {
    case create, update, delete

    init(_ kind: EzSyncFFI.ChangeKind) {
        self = switch kind {
        case .create: .create
        case .update: .update
        case .delete: .delete
        }
    }
}

/// A change to one record, from this app or from the server.
public struct Change: Equatable, Sendable {
    /// The collection's name.
    public let collection: String
    /// The key as text, or a JSON array of a composite key's values.
    public let recordID: String
    /// What the change does.
    public let kind: ChangeKind
    /// The row's fields as JSON; `nil` for a deleted record.
    public let json: String?

    /// The row; `nil` for a deleted record.
    public func row<Record: SyncRecord>(_ type: Record.Type = Record.self) throws -> Record? {
        try json.map { try RowCoder.decode(type, from: $0) }
    }

    init(_ change: EzSyncFFI.Change) {
        collection = change.collection
        recordID = change.recordId
        kind = ChangeKind(change.kind)
        json = change.row
    }
}

/// How far a collection's download is.
public struct PullState: Equatable, Sendable {
    /// There is something to show: the data was downloaded before, or just now.
    public var isAvailable = false
    /// Whether the server has data for the collection; `nil` until known.
    public var hasRemoteData: Bool?
    /// The server's current data is here.
    public var isCaughtUp = false
    /// How many changes this download brought.
    public var pulled = 0
    /// How many it will bring, when the server counted them.
    public var total: Int?
    /// When a download last brought something.
    public var lastPulledAt: Date?

    init() {}

    init(_ state: EzSyncFFI.PullState) {
        isAvailable = state.available
        hasRemoteData = state.hasRemoteData
        isCaughtUp = state.caughtUp
        pulled = Int(state.pulled)
        total = state.total.map { Int($0) }
        lastPulledAt = state.lastPulledAt.map { Date(timeIntervalSince1970: $0 / 1000) }
    }
}

/// Something the client did or saw.
public enum SyncEvent: Equatable, Sendable {
    /// Writes of this app were saved.
    case localChanges([Change])
    /// Changes from the server were saved.
    case remoteChanges([Change])
    /// The server took writes, or sent changes.
    case synced
    /// Syncing failed. The client tries again by itself.
    case failed(reason: String)
    /// The server refused a write for good. See ``SyncClient/discard(_:)`` and
    /// ``SyncClient/retryRejected()``.
    case writeRejected(writeID: String, collection: String, reason: String)
}

/// A server change to a record that has local writes the server has not taken yet.
public struct Conflict: Sendable {
    /// The server's change.
    public let remote: Change
    /// The local row as JSON; `nil` if the record was deleted here.
    public let localJSON: String?

    /// The collection's name.
    public var collection: String { remote.collection }

    /// The server's row; `nil` if the record was deleted there.
    public func remoteRow<Record: SyncRecord>(_ type: Record.Type = Record.self) throws -> Record? {
        try remote.row(type)
    }

    /// The local row; `nil` if the record was deleted here.
    public func localRow<Record: SyncRecord>(_ type: Record.Type = Record.self) throws -> Record? {
        try localJSON.map { try RowCoder.decode(type, from: $0) }
    }
}

/// What to do about a ``Conflict``.
public enum Resolution: Sendable {
    /// Keep the local writes, and send them.
    case local
    /// Take the server's change, and drop the local writes.
    case remote
    /// Save and send this row instead of either side.
    case merge(any SyncRecord)
}
