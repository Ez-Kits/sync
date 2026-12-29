import EzSync
import Foundation
import GRDB
import XCTest

struct Todo: SyncRecord, FetchableRecord, TableRecord, Equatable {
    static let collectionName = "todos"
    static let databaseTableName = "todos"
    static let table: SyncTable? = SyncTable("todos", json: ["tags"])
    var id: String
    var title: String
    var done = false
    var tags: [String] = []
    var due: Date?
}

final class GRDBTests: XCTestCase {
    private func database(_ database: any DatabaseWriter) throws -> any DatabaseWriter {
        var migrator = DatabaseMigrator()
        migrator.registerMigration("todos") { db in
            try db.create(table: "todos") { table in
                table.primaryKey("id", .text)
                table.column("title", .text).notNull().unique()
                table.column("done", .boolean).notNull()
                table.column("tags", .jsonText).notNull()
                table.column("due", .datetime)
            }
        }
        try migrator.migrate(database)
        return database
    }

    func testKeepsItsDataInTheAppsDatabase() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        for writer: any DatabaseWriter in [
            try DatabaseQueue(), try DatabasePool(path: folder.appendingPathComponent("app.db").path),
        ] {
            let database = try database(writer)
            let client = try await SyncClient.open(GRDBAdapter(database: database), collections: [Todo.self])
            let due = Date(timeIntervalSince1970: 1_700_000_000)
            let milk = Todo(id: "1", title: "Milk", tags: ["shop"], due: due)
            try await client.insert(milk)
            let stored = try await client.get(Todo.self, key: "1")
            XCTAssertEqual(stored, milk)
            let fetched = try await database.read { db in try Todo.fetchAll(db) }
            XCTAssertEqual(fetched, [milk])

            // GRDB's own observation, and a live query of the client.
            let observed = ValueObservation.tracking { db in try Todo.order(Column("title")).fetchAll(db) }
                .values(in: database)
            let live = client.liveQuery([Todo.self]) { _ in
                try await database.read { db in try Todo.fetchCount(db) }
            }
            var observedRows = observed.makeAsyncIterator()
            var counts = live.makeAsyncIterator()
            var titles = try await observedRows.next()?.map(\.title)
            XCTAssertEqual(titles, ["Milk"])
            var count = try await counts.next()
            XCTAssertEqual(count, 1)
            try await client.insert(Todo(id: "2", title: "Bread", done: true))
            titles = try await observedRows.next()?.map(\.title)
            XCTAssertEqual(titles, ["Bread", "Milk"])
            count = try await counts.next()
            XCTAssertEqual(count, 2)

            // One write fails: nothing of the transaction stays.
            do {
                try await client.write {
                    try $0.insert(Todo(id: "3", title: "Eggs"))
                    try $0.insert(Todo(id: "4", title: "Milk"))
                }
                XCTFail("the title is taken")
            } catch {
                XCTAssertTrue(error.localizedDescription.contains("UNIQUE"), "\(error)")
            }
            let left = try await database.read { db in try Todo.fetchCount(db) }
            XCTAssertEqual(left, 2)
            await client.close()
        }
    }
}
