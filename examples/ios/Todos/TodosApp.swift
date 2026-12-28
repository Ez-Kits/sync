import EzSync
import SwiftUI

/// The same fields as `examples/sync-durable-object/src/db/schema.ts`.
struct Todo: SyncRecord, Identifiable {
    static let collectionName = "todos"
    var id = UUID().uuidString
    var title: String
    var completed = false
    var updatedAt = Todo.now()

    /// The server keeps the time as a number.
    static func now() -> Int { Int(Date().timeIntervalSince1970 * 1000) }
}

/// `wrangler dev` on this Mac, as the simulator reaches it.
let server = URL(string: "http://127.0.0.1:8787/api/sync")!

@main
struct TodosApp: App {
    /// One client for as long as the app runs.
    @State private var client: SyncClient?
    @State private var problem: String?

    var body: some Scene {
        WindowGroup {
            if let client {
                TodoList(client: client).task { await client.syncWhileVisible() }
            } else {
                Text(problem ?? "").task { await open() }
            }
        }
    }

    private func open() async {
        do {
            client = try await SyncClient.open(
                .file("todos.db"), collections: [Todo.self],
                // The example server's demo token: `<user>.<expiresAt>`.
                servers: [DurableObject(url: server) { "demo.\(Todo.now() + 3_600_000)" }])
        } catch {
            problem = error.localizedDescription
        }
    }
}
