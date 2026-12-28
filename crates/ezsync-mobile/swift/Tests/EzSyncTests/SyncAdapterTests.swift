import Foundation
import XCTest

@testable import EzSync

struct Note: SyncRecord, Equatable {
    static let collectionName = "notes"
    var id: String
    var title: String
    var pinned: Bool?
}

struct Draft: SyncRecord, Equatable {
    static let collectionName = "drafts"
    var id: String
}

/// A server in memory that keeps revisions, and refuses the title "bad".
private actor MemoryServer: SyncAdapter {
    nonisolated let collections: [any SyncRecord.Type]?
    nonisolated let keepsRevisions = true
    private(set) var rows: [String: (note: Note?, rev: Int)] = [:]
    private(set) var pulls: [[String: String]] = []
    private(set) var isCancelled = false
    private(set) var live: PullStream?

    init(collections: [any SyncRecord.Type]? = nil) { self.collections = collections }

    func set(_ note: Note, rev: Int) { rows[note.id] = (note, rev) }

    func change(_ id: String) throws -> RemoteChange {
        guard let row = rows[id] else { throw SyncError(message: "no row \(id)") }
        guard let note = row.note else { return try .delete(Note.self, key: id, rev: row.rev) }
        return try .save(note, rev: row.rev)
    }

    func pull(_ stream: PullStream) async throws {
        pulls.append(stream.checkpoints)
        let changes = try rows.keys.sorted().map(change)
        stream.count("notes", total: changes.count)
        try stream.preview("notes", Array(changes.prefix(1)))
        try stream.commit(changes, checkpoints: ["notes": "\(pulls.count)"])
        stream.caughtUp()
        live = stream
        do {
            while true { try await Task.sleep(nanoseconds: 1_000_000_000) }
        } catch {
            isCancelled = true
            throw error
        }
    }

    func push(_ batch: PushBatch) async throws {
        for write in batch.writes {
            let note = try write.json.map { try RowCoder.decode(Note.self, from: $0) }
            if note?.title == "bad" { throw PushError.rejected(reason: "no bad titles") }
            let rev = rows[write.recordID]?.rev ?? 0
            guard write.rev == rev + 1 else { throw PushError.conflict([try change(write.recordID)]) }
            XCTAssertEqual(write.keyJSON, "\"\(write.recordID)\"")
            rows[write.recordID] = (note, rev + 1)
            try await batch.accept([write])
        }
    }
}

/// Pulls once and is done; every push fails for now.
private struct Once: SyncAdapter {
    var collections: [any SyncRecord.Type]? { [Member.self] }

    func pull(_ stream: PullStream) async throws {
        XCTAssertEqual(stream.collections, ["members"])
        try stream.commit([
            .save(Member(group: "g", user: 1, role: "owner")),
            .save(in: "members", json: #"{"group":"g","user":2,"role":"guest"}"#),
            .delete(Member.self, key: Member.Key(group: "g", user: 2)),
        ])
    }

    func push(_ batch: PushBatch) async throws { throw SyncError(message: "offline") }
}

final class SyncAdapterTests: XCTestCase {
    private func until(_ fits: () async throws -> Bool) async throws {
        for _ in 0..<1_000 {
            if try await fits() { return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("it never happened")
    }

    func testSyncsWithAServerOfTheApp() async throws {
        let server = MemoryServer()
        await server.set(Note(id: "a", title: "from the server"), rev: 1)
        let client = try await SyncClient.open(.memory, collections: [Note.self], servers: [server])
        let events = client.events
        client.start()
        let state = try await client.pullState(of: Note.self).first { $0.isCaughtUp }
        XCTAssertEqual(state.pulled, 1)
        XCTAssertEqual(state.total, 1)
        var notes = try await client.all(Note.self)
        XCTAssertEqual(notes, [Note(id: "a", title: "from the server")])

        try await client.insert(Note(id: "b", title: "mine"))
        try await client.delete(Note(id: "a", title: ""))
        try await client.insert(Note(id: "c", title: "bad"))
        let event = try await events.first { if case .writeRejected = $0 { true } else { false } }
        guard case .writeRejected(let id, _, let reason) = event else { return XCTFail("\(event)") }
        XCTAssertEqual(reason, "no bad titles")
        _ = try await client.pendingWrites.first { $0 == 1 }
        try await client.discard(id)
        var rows = await server.rows
        XCTAssertEqual(rows["b"]?.note, Note(id: "b", title: "mine"))
        XCTAssertNil(rows["a"]?.note)
        XCTAssertEqual(rows["a"]?.rev, 2)

        // Another device was first: the local write is made again on top of its row.
        await server.set(Note(id: "b", title: "theirs", pinned: true), rev: 2)
        struct Title: Encodable { var id: String; var title: String }
        try await client.update(Note.self, fields: Title(id: "b", title: "mine again"))
        _ = try await client.pendingWrites.first { $0 == 0 }
        rows = await server.rows
        XCTAssertEqual(rows["b"]?.rev, 3)
        let note = try await client.get(Note.self, key: "b")
        XCTAssertEqual(note, Note(id: "b", title: "mine again", pinned: true))

        // A listener's change, and a failure that starts the pull again.
        await server.set(Note(id: "d", title: "live"), rev: 1)
        let change = try await server.change("d")
        let live = await server.live
        let stream = try XCTUnwrap(live)
        try stream.commit([change], checkpoints: ["notes": "live"])
        _ = try await client.observe(Note.self, key: "d").first { $0 != nil }
        stream.fail(SyncError(message: "the connection broke"))
        try await until { await server.pulls.count >= 2 }
        let pulls = await server.pulls
        XCTAssertEqual(pulls[1], ["notes": "live"])
        try await until { await server.isCancelled }
        notes = try await client.all(Note.self)
        XCTAssertEqual(notes.map(\.id), ["b", "c", "d"])
        await client.close()
    }

    func testEachCollectionHasItsOwnServerOrNone() async throws {
        let client = try await SyncClient.open(
            .memory, collections: [Note.self, Member.self, Draft.self],
            servers: [MemoryServer(collections: [Note.self]), Once()])
        let events = client.events
        client.start()
        // Returning from `pull` means caught up.
        _ = try await client.pullState(of: Member.self).first { $0.isCaughtUp }
        let members = try await client.all(Member.self)
        XCTAssertEqual(members, [Member(group: "g", user: 1, role: "owner")])
        try await client.insert(Draft(id: "stays here"))
        var waiting = try await client.pendingWrites.first { _ in true }
        XCTAssertEqual(waiting, 0)
        try await client.insert(Member(group: "g", user: 3, role: "guest"))
        _ = try await events.first { $0 == .failed(reason: "offline") }
        waiting = try await client.pendingWrites.first { _ in true }
        XCTAssertEqual(waiting, 1)
        await client.close()

        do {
            _ = try await SyncClient.open(
                .memory, collections: [Note.self], servers: [MemoryServer(), MemoryServer()])
            XCTFail("it opened")
        } catch let error as SyncError {
            XCTAssertTrue(error.message.contains("only one server"), error.message)
        }
    }
}
