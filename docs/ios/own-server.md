---
title: Your own server on iOS
sidebarTitle: Your own server
description: Connect the client to any server with two functions in Swift.
---

Durable Objects are not the only choice. A `SyncAdapter` connects the client to any server, or to an SDK such as Firestore's. You write two functions, and Ez Sync does the rest: it keeps the order, tries again, and finds conflicts.

- `pull` brings the server's changes with `stream.commit`, each time with a checkpoint: a text that says where to go on. It runs while the client syncs, and its task is cancelled when the client pauses.
- `push` sends writes. When it returns, they count as saved.

## An adapter for a REST API

This adapter talks to the server in [A small server](../backends/rest-server.md), which you can run and change. `GET /sync/todos?since=<cursor>` returns the changes after a cursor, and `POST /sync` saves writes.

```swift file=RestAdapter.swift
import EzSync
import Foundation

struct RestAdapter: SyncAdapter {
    let server: String  // such as "https://api.example.com"

    struct Page: Decodable {
        struct Change: Decodable { var id: String; var deleted: Bool; var data: Todo? }
        var changes: [Change]
        var cursor: String
    }

    func pull(_ stream: PullStream) async throws {
        var cursor = stream.checkpoints["todos"] ?? ""
        while true {
            let data = try await send(URLRequest(url: URL(string: "\(server)/sync/todos?since=\(cursor)")!))
            let page = try JSONDecoder().decode(Page.self, from: data)
            let changes = try page.changes.map { change in
                if let todo = change.data, !change.deleted { return try RemoteChange.save(todo) }
                return try RemoteChange.delete(Todo.self, key: change.id)
            }
            try stream.commit(changes, checkpoints: ["todos": page.cursor])
            stream.caughtUp()
            cursor = page.cursor
            try await Task.sleep(nanoseconds: 5_000_000_000)
        }
    }

    func push(_ batch: PushBatch) async throws {
        let events = batch.writes.map { write in
            """
            {"eventId":"\(write.id)","collection":"\(write.collection)","type":"\(write.kind)",\
            "id":\(write.keyJSON),"data":\(write.json ?? "null")}
            """
        }
        var request = URLRequest(url: URL(string: "\(server)/sync")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{\"events\":[\(events.joined(separator: ","))]}".utf8)
        _ = try await send(request)
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: return data
        case 403, 422: throw PushError.rejected(reason: "The server refused the change")
        default: throw URLError(.badServerResponse)
        }
    }
}
```

## Use it

Pass it where the Durable Object was:

```swift
let client = try await SyncClient.open(
    .file("todos.db"),
    collections: [Todo.self],
    servers: [RestAdapter(server: "https://api.example.com")]
)
```

## When your server calls you

If your server or SDK calls you when something changes, call `stream.commit` from its listener, from any thread. Keep `pull` running until its task is cancelled, and remove the listener then. Report an error of the listener with `stream.fail(error)`.

## Rules

- **Start from the checkpoints** that `pull` gets. It runs again after every pause and every error.
- **Accept a write twice.** After a network error, the same writes come again. `write.id` stays the same, so your server can skip one that it has.
- **Reject only for good.** `PushError.rejected` sets a write aside. Any other error sends it again later, which is right for a lost connection or an expired token.
- **Turn on `keepsRevisions`** if your server counts the writes of each record. Every write then has a `rev`, and `PushError.conflict` reports that another device was first.

## Use several servers

A server can sync some of the collections. One without a list syncs all the others:

```swift
let servers: [any SyncServer] = [
    RestAdapter(server: "https://api.example.com"),
    DurableObject(url: url, collections: [Member.self]) { try await signedInUser.idToken() },
]
```

In your own adapter, add a `collections` property. A collection that no server syncs stays on the device.
