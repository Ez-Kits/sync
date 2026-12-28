import Foundation

/// A type whose values are the rows of a synced collection.
///
/// ```swift
/// struct Todo: SyncRecord {
///     static let collectionName = "todos"
///     var id: String
///     var title: String
/// }
/// ```
public protocol SyncRecord: Codable, Sendable {
    /// The collection's name, as the server knows it.
    static var collectionName: String { get }

    /// The fields of the primary key, as they are stored: one, or several for a composite key.
    /// The default is `id`.
    static var primaryKey: [String] { get }
}

extension SyncRecord {
    public static var primaryKey: [String] { ["id"] }
}

/// Something the client could not do.
public struct SyncError: Error, Equatable, LocalizedError {
    /// What went wrong.
    public let message: String

    public var errorDescription: String? { message }
}
