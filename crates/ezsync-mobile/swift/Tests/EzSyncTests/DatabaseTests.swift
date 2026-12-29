import Foundation
import XCTest

@testable import EzSync

struct Chore: SyncRecord, Equatable {
    static let collectionName = "tasks"
    static let table: SyncTable? = "tasks"
    var id: String
    var listId: String
    var title: String
    var done = false
    var tags: [String] = []
    var due: Date?
}

struct TaskList: SyncRecord, Equatable {
    static let collectionName = "lists"
    static let table: SyncTable? = SyncTable("task_lists", booleans: ["shared"])
    var id: String
    var name: String
    var shared = false
}

private let tables = [
    "CREATE TABLE task_lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, shared INTEGER NOT NULL)",
    """
    CREATE TABLE tasks (
        id TEXT PRIMARY KEY, listId TEXT NOT NULL, title TEXT NOT NULL,
        done BOOLEAN NOT NULL, tags JSON NOT NULL, due TEXT
    )
    """,
]

final class DatabaseTests: XCTestCase {
    private func open() async throws -> SyncClient {
        try await SyncClient.open(.memory, collections: [Chore.self, TaskList.self], migrations: tables)
    }

    func testQueriesTables() async throws {
        let client = try await open()
        let due = Date(timeIntervalSince1970: 1_700_000_000)
        let milk = Chore(id: "1", listId: "home", title: "Milk", tags: ["shop"], due: due)
        let bread = Chore(id: "2", listId: "home", title: "Bread", done: true)
        let home = TaskList(id: "home", name: "Home", shared: true)
        try await client.write {
            try $0.insert(home)
            try $0.insert(milk)
            try $0.insert(bread)
        }
        let all = try await client.all(Chore.self)
        XCTAssertEqual(all, [milk, bread])
        let list = try await client.get(TaskList.self, key: "home")
        XCTAssertEqual(list, home)

        var found = try await client.query(Chore.self, "SELECT * FROM tasks WHERE done = ?", [false])
        XCTAssertEqual(found, [milk])
        found = try await client.query(
            Chore.self, "SELECT * FROM tasks WHERE title = ? AND due <= ? AND ? IS NULL", ["Milk", due, nil])
        XCTAssertEqual(found, [milk])

        struct Count: Decodable { var name: String; var open: Int }
        let counts = try await client.query(
            Count.self,
            """
            SELECT task_lists.name, count(*) AS open
            FROM task_lists JOIN tasks ON tasks.listId = task_lists.id WHERE NOT tasks.done GROUP BY task_lists.id
            """)
        XCTAssertEqual(counts.map(\.name), ["Home"])
        XCTAssertEqual(counts.map(\.open), [1])

        do {
            _ = try await client.query(Chore.self, "DELETE FROM tasks")
            XCTFail("a query must not write")
        } catch {
            XCTAssertTrue(error.localizedDescription.contains("can only read"), "\(error)")
        }
        await client.close()
    }

    func testLiveQueriesRunAgainAfterAChange() async throws {
        let client = try await open()
        let titles = client.liveQuery([Chore.self]) { client in
            try await client.query(Chore.self, "SELECT * FROM tasks WHERE NOT done ORDER BY title").map(\.title)
        }
        var results = titles.makeAsyncIterator()
        var result = try await results.next()
        XCTAssertEqual(result, [])
        // Neither changes the result: another collection, and a row that the query leaves out.
        try await client.insert(TaskList(id: "home", name: "Home"))
        try await client.insert(Chore(id: "0", listId: "home", title: "Done", done: true))
        try await client.insert(Chore(id: "1", listId: "home", title: "Milk"))
        result = try await results.next()
        XCTAssertEqual(result, ["Milk"])
        try await client.insert(Chore(id: "2", listId: "home", title: "Bread"))
        result = try await results.next()
        XCTAssertEqual(result, ["Bread", "Milk"])

        // Every collection, and a query that is not SQL.
        let count = try await client.liveQuery { try await $0.all(TaskList.self).count }.first { _ in true }
        XCTAssertEqual(count, 1)
        do {
            _ = try await client.liveQuery { try await $0.query(Chore.self, "SELECT") }.first { _ in true }
            XCTFail("the query is wrong")
        } catch {}
        await client.close()
    }
}
