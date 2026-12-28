import Foundation
import XCTest

@testable import EzSync

struct Todo: SyncRecord, Equatable {
    static let collectionName = "todos"
    var id: String
    var title: String
    var done = false
    var note: String?
    var due: Date?
    var tags: [Tag] = []

    struct Tag: Codable, Equatable, Sendable {
        var name: String
        var color: String?
    }
}

struct Member: SyncRecord, Equatable {
    static let collectionName = "members"
    static let primaryKey = ["group", "user"]
    var group: String
    var user: Int
    var role: String

    struct Key: Encodable { var group: String; var user: Int }
}

struct Unknown: SyncRecord {
    static let collectionName = "unknown"
    var id: String
}

extension AsyncSequence {
    /// The first element that fits; the test fails when the sequence ends without one.
    func first(where fits: (Element) -> Bool) async throws -> Element {
        for try await element in self where fits(element) { return element }
        throw SyncError(message: "the sequence ended")
    }
}

final class SyncClientTests: XCTestCase {
    private func open(_ storage: Storage = .memory) async throws -> SyncClient {
        try await SyncClient.open(storage, collections: [Todo.self, Member.self])
    }

    func testReadsAndWritesTypedRows() async throws {
        let client = try await open()
        let due = Date(timeIntervalSince1970: 1_700_000_000.25)
        let second = Todo(id: "b", title: "second", done: true, note: "keep", due: due, tags: [.init(name: "home")])
        try await client.insert(second)
        try await client.insert(Todo(id: "a", title: "first"))
        var rows = try await client.all(Todo.self)
        XCTAssertEqual(rows, [Todo(id: "a", title: "first"), second])

        // A property set back to nil is saved too.
        try await client.update(Todo(id: "b", title: "second"))
        var row = try await client.get(Todo.self, key: "b")
        XCTAssertEqual(row, Todo(id: "b", title: "second"))

        struct Done: Encodable { var id: String; var done: Bool }
        try await client.update(Todo.self, fields: Done(id: "a", done: true))
        row = try await client.get(Todo.self, key: "a")
        XCTAssertEqual(row, Todo(id: "a", title: "first", done: true))
        try await client.delete(Todo(id: "a", title: ""))
        try await client.delete(Todo.self, key: "b")
        try await client.delete(Todo.self, key: "missing")
        rows = try await client.all(Todo.self)
        XCTAssertEqual(rows, [])
        await client.close()
    }

    func testRowsAsJSON() throws {
        let json = try RowCoder.encode(
            Todo(id: "a", title: "x", due: Date(timeIntervalSince1970: 0), tags: [.init(name: "t")]))
        let row = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(row["due"] as? String, "1970-01-01T00:00:00.000Z")
        XCTAssertTrue(row["note"] is NSNull)
        XCTAssertEqual(row["done"] as? Bool, false)
        let tags = try XCTUnwrap(row["tags"] as? [[String: Any]])
        XCTAssertTrue(tags[0]["color"] is NSNull)
        for due in ["\"1970-01-01T00:00:01Z\"", "\"1970-01-01T00:00:01.000Z\"", "1000"] {
            let row = "{\"id\":\"a\",\"title\":\"x\",\"done\":false,\"tags\":[],\"due\":\(due)}"
            XCTAssertEqual(try RowCoder.decode(Todo.self, from: row).due, Date(timeIntervalSince1970: 1))
        }
        XCTAssertThrowsError(try RowCoder.decode(Date.self, from: "\"soon\""))
        XCTAssertEqual(try RowCoder.encode("a\"b"), "\"a\\\"b\"")
        XCTAssertEqual(try RowCoder.encode(7), "7")
    }

    func testCompositeKeys() async throws {
        let client = try await open()
        let member = Member(group: "g", user: 7, role: "owner")
        try await client.insert(member)
        var found = try await client.get(Member.self, key: Member.Key(group: "g", user: 7))
        XCTAssertEqual(found, member)
        try await client.delete(Member.self, key: Member.Key(group: "g", user: 7))
        found = try await client.get(Member.self, key: Member.Key(group: "g", user: 7))
        XCTAssertNil(found)
        await client.close()
    }

    func testATransactionSavesEverythingOrNothing() async throws {
        let client = try await open()
        try await client.write {
            try $0.insert(Todo(id: "a", title: "one"))
            try $0.insert(Member(group: "g", user: 1, role: "owner"))
            try $0.update(Todo(id: "a", title: "two"))
        }
        let waiting = try await client.pendingWrites.first { _ in true }
        XCTAssertEqual(waiting, 3)
        do {
            try await client.write {
                try $0.delete(Todo(id: "a", title: ""))
                try $0.insert(Unknown(id: "a"))
            }
            XCTFail("the write went through")
        } catch let error as SyncError {
            XCTAssertTrue(error.message.contains("\"unknown\" is not a collection"), error.message)
        }
        let rows = try await client.all(Todo.self)
        XCTAssertEqual(rows.map(\.title), ["two"])
        await client.close()
    }

    func testObservesRowsAndEvents() async throws {
        let client = try await open()
        let lists = client.observe(Todo.self)
        let one = client.observe(Todo.self, key: "a")
        let events = client.events
        try await client.insert(Todo(id: "a", title: "one"))
        try await client.insert(Todo(id: "b", title: "two"))
        try await client.update(Todo(id: "a", title: "one", done: true))
        let list = try await lists.first { $0.count == 2 && $0[0].done }
        XCTAssertEqual(list.map(\.id), ["a", "b"])
        let row = try await one.first { $0?.done == true }
        XCTAssertEqual(row?.title, "one")
        guard case .localChanges(let changes) = try await events.first(where: { _ in true }) else {
            return XCTFail("not a local change")
        }
        XCTAssertEqual(changes.map(\.recordID), ["a"])
        XCTAssertEqual(changes[0].kind, .create)
        XCTAssertEqual(try changes[0].row(Todo.self), Todo(id: "a", title: "one"))
        let pull = try await client.pullState(of: Todo.self).first { _ in true }
        XCTAssertEqual(pull, PullState())

        // Closing ends the streams.
        let rest = client.observe(Todo.self)
        let ended = Task { for try await _ in rest {} }
        await client.close()
        _ = await ended.result
    }

    func testOneClientPerFileWhichKeepsTheData() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = Storage.url(folder.appendingPathComponent("app.db"))
        let client = try await open(file)
        try await client.insert(Todo(id: "a", title: "kept"))
        do {
            _ = try await open(file)
            XCTFail("opened twice")
        } catch let error as SyncError {
            XCTAssertTrue(error.message.contains("already open"), error.message)
        }
        await client.close()
        client.start()  // ignored once closed
        let again = try await open(file)
        let rows = try await again.all(Todo.self)
        XCTAssertEqual(rows.map(\.title), ["kept"])
        await again.close()
    }

    /// Reaches the network with TLS and calls back into Swift for the token and the error.
    func testConnectsWithTLS() async throws {
        let url = try XCTUnwrap(URL(string: "wss://example.com/sync"))
        let client = try await SyncClient.open(
            .memory, collections: [Todo.self], servers: [DurableObject(url: url) { "token" }])
        let events = client.events
        client.start()
        let event = try await events.first {
            if case .failed = $0 { true } else { false }
        }
        guard case .failed(let reason) = event else { return XCTFail("no failure") }
        XCTAssertTrue(reason.contains("HTTP error"), reason)
        await client.close()
    }
}
