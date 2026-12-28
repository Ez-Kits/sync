import Foundation
import XCTest

@testable import EzSync

/// The `todos` table of `packages/sync-durable-object/tests-e2e/schema.ts`.
struct ServerTodo: SyncRecord, Equatable {
    static let collectionName = "todos"
    var id: String
    var title: String
    var done = 0
}

/// Two devices and the real Durable Object. `packages/sync-durable-object/tests-native` starts the
/// server and runs this with its address.
final class ServerTests: XCTestCase {
    private actor Calls {
        private var count = 0
        func next() -> Int {
            count += 1
            return count
        }
    }

    private func device(
        _ url: String, _ user: String, resolver: (@Sendable (Conflict) throws -> Resolution)? = nil
    ) async throws -> SyncClient {
        let calls = Calls()
        let server = DurableObject(url: try XCTUnwrap(URL(string: url))) {
            // The first token cannot be had: the client tries again.
            if await calls.next() == 1 { throw SyncError(message: "signed out") }
            return "\(user):\(Int(Date().timeIntervalSince1970 * 1000) + 600_000)"
        }
        return try await SyncClient.open(.memory, collections: [ServerTodo.self], servers: [server], resolver: resolver)
    }

    func testTwoDevicesSyncResolveAConflictAndHearAboutARefusedWrite() async throws {
        guard let url = ProcessInfo.processInfo.environment["EZSYNC_TEST_URL"] else {
            throw XCTSkip("no server")
        }
        let user = "swift-\(UUID().uuidString)"
        let phone = try await device(url, user)
        let events = phone.events
        phone.start()
        let failure = try await events.first { if case .failed = $0 { true } else { false } }
        XCTAssertEqual(failure, .failed(reason: "signed out"))
        try await phone.insert(ServerTodo(id: "a", title: "from the phone"))
        _ = try await phone.pendingWrites.first { $0 == 0 }

        let tablet = try await device(url, user) { conflict in
            guard var mine = try conflict.localRow(ServerTodo.self), let theirs = try conflict.remoteRow(ServerTodo.self)
            else { return .local }
            mine.title += " and \(theirs.title)"
            return .merge(mine)
        }
        tablet.start()
        let arrived = try await tablet.observe(ServerTodo.self, key: "a").first { $0 != nil }
        XCTAssertEqual(arrived?.title, "from the phone")
        _ = try await tablet.pullState(of: ServerTodo.self).first { $0.isCaughtUp && $0.hasRemoteData == true }

        // Both change the same record while the tablet is paused.
        tablet.pause()
        try await tablet.update(ServerTodo(id: "a", title: "tablet"))
        try await phone.update(ServerTodo(id: "a", title: "phone"))
        _ = try await phone.pendingWrites.first { $0 == 0 }
        tablet.start()
        _ = try await phone.observe(ServerTodo.self, key: "a").first { $0?.title == "tablet and phone" }
        let merged = try await tablet.get(ServerTodo.self, key: "a")
        XCTAssertEqual(merged?.title, "tablet and phone")
        _ = try await tablet.pendingWrites.first { $0 == 0 }

        let later = phone.events
        try await phone.insert(ServerTodo(id: "b", title: "bad"))
        let refused = try await later.first { if case .writeRejected = $0 { true } else { false } }
        guard case .writeRejected(let id, "todos", _) = refused else { return XCTFail("not refused") }
        let rejected = try await phone.rejectedWrites()
        XCTAssertEqual(rejected, [id])
        phone.retryRejected()
        try await phone.discard(id)
        _ = try await phone.pendingWrites.first { $0 == 0 }

        await phone.close()
        await tablet.close()
    }
}
