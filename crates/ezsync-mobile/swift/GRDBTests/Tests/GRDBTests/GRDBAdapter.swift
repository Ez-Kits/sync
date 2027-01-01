// The adapter of docs/ios/own-database.md. Keep them the same.
import EzSync
import GRDB

struct GRDBAdapter: DatabaseAdapter {
    let database: any DatabaseWriter

    func transaction(_ work: @escaping @Sendable (any DatabaseTransaction) throws -> Void) async throws {
        try await database.write { try work(GRDBTransaction(database: $0)) }
    }
}

struct GRDBTransaction: DatabaseTransaction {
    let database: Database

    func execute(_ sql: String, _ arguments: [SQLValue]) throws {
        try database.execute(sql: sql, arguments: StatementArguments(arguments.map(\.grdb)))
    }

    func query(_ sql: String, _ arguments: [SQLValue]) throws -> [[SQLValue]] {
        try Row.fetchAll(database, sql: sql, arguments: StatementArguments(arguments.map(\.grdb)))
            .map { row in row.databaseValues.map { SQLValue(grdb: $0) } }
    }
}

extension SQLValue {
    init(grdb value: DatabaseValue) {
        switch value.storage {
        case .int64(let number): self = .integer(number)
        case .double(let number): self = .real(number)
        case .string(let text): self = .text(text)
        case .null, .blob: self = .null
        }
    }

    var grdb: DatabaseValue {
        switch self {
        case .null: .null
        case .integer(let number): number.databaseValue
        case .real(let number): number.databaseValue
        case .text(let text): text.databaseValue
        }
    }
}
