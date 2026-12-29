import EzSyncFFI
import Foundation

/// The table that holds a collection's rows: a column for each field to keep, named like the
/// field. ``SyncClient/query(_:_:_:)`` can read it.
///
/// SQLite has no type for `Bool`, arrays and nested values. A column declared as `BOOLEAN` or
/// `JSON` is recognized. Name the others here.
public struct SyncTable: Sendable, ExpressibleByStringLiteral {
    let config: EzSyncFFI.TableConfig

    /// - Parameters:
    ///   - name: The table's name.
    ///   - booleans: Columns that hold `0` or `1` for a `Bool`.
    ///   - json: Columns that hold an array or a nested value as JSON text.
    public init(_ name: String, booleans: [String] = [], json: [String] = []) {
        config = .init(name: name, booleans: booleans, json: json)
    }

    public init(stringLiteral name: String) { self.init(name) }
}

/// A value in SQLite.
public enum SQLValue: Equatable, Sendable {
    case null
    case integer(Int64)
    case real(Double)
    case text(String)

    init(_ value: EzSyncFFI.SqlValue) {
        self = switch value {
        case .null: .null
        case .integer(let value): .integer(value)
        case .real(let value): .real(value)
        case .text(let value): .text(value)
        }
    }

    var engine: EzSyncFFI.SqlValue {
        switch self {
        case .null: .null
        case .integer(let value): .integer(value: value)
        case .real(let value): .real(value: value)
        case .text(let value): .text(value: value)
        }
    }
}

/// Keeps the client's data in your app's own SQLite database, opened with GRDB or another library.
/// Synced rows and the client's bookkeeping are written through that library, so its own queries
/// see every change. It needs SQLite 3.24 or newer.
public protocol DatabaseAdapter: Sendable {
    /// Run `work` in one transaction that can write. Commit when it returns, and roll back when it
    /// throws. The client asks for one transaction at a time.
    ///
    /// `work` blocks its thread until the transaction is over, so run it on your library's own
    /// queue, not on the main thread.
    func transaction(_ work: @escaping @Sendable (any DatabaseTransaction) throws -> Void) async throws
}

/// An open transaction of your database. Placeholders in the SQL are `?1`, `?2` and so on.
public protocol DatabaseTransaction {
    /// Run a statement that returns no rows.
    func execute(_ sql: String, _ arguments: [SQLValue]) throws

    /// Run a query. Each row has its values in the order of the query's columns.
    func query(_ sql: String, _ arguments: [SQLValue]) throws -> [[SQLValue]]
}

final class EngineDatabase: EzSyncFFI.DatabaseAdapter {
    private let adapter: any DatabaseAdapter

    init(_ adapter: any DatabaseAdapter) { self.adapter = adapter }

    func transaction(steps: EzSyncFFI.DatabaseSteps) async throws {
        do {
            try await adapter.transaction { transaction in
                while let step = try steps.waitNext() {
                    let arguments = step.arguments.map { SQLValue($0) }
                    do {
                        if step.returnsRows {
                            let rows = try transaction.query(step.sql, arguments)
                            steps.answer(rows: rows.map { row in row.map(\.engine) })
                        } else {
                            try transaction.execute(step.sql, arguments)
                            steps.answer(rows: [])
                        }
                    } catch {
                        // The next step is then to roll back.
                        steps.fail(reason: toEngineReason(error))
                    }
                }
            }
        } catch {
            throw toEngineError(error)
        }
    }
}
