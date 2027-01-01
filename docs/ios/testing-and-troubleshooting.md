---
title: Testing and problems on iOS
sidebarTitle: Testing and problems
description: Test your code without a server, and fix the common problems.
---

## Test without a server

`.memory` keeps the data in memory, so each test starts empty and leaves nothing behind. Without `servers`, nothing is sent:

```swift file=TodoTests.swift
import EzSync
import XCTest

@testable import MyApp

final class TodoTests: XCTestCase {
    func testSavesATodo() async throws {
        let client = try await SyncClient.open(.memory, collections: [Todo.self])
        try await client.insert(Todo(id: "1", title: "Buy milk"))

        let todos = try await client.all(Todo.self)
        XCTAssertEqual(todos.map(\.title), ["Buy milk"])
        await client.close()
    }
}
```

`.memory` is also right for SwiftUI previews.

## Test with a server that you control

A `SyncAdapter` in the test plays the server. This one keeps what the app sends:

```swift
actor FakeServer: SyncAdapter {
    private(set) var pushed: [PendingWrite] = []

    func pull(_ stream: PullStream) async throws {
        stream.caughtUp()
        while true { try await Task.sleep(nanoseconds: 1_000_000_000) }  // until the client pauses
    }

    func push(_ batch: PushBatch) async throws {
        pushed += batch.writes
    }
}
```

Pass it in `servers`, and call `client.start()`. Pushes take a moment, so read `pendingWrites` until it is `0` before you check `pushed`. Throw `PushError.rejected(reason: "Not allowed")` in `push` to test [rejected writes](conflicts-and-rejected-writes.md#handle-rejected-writes).

## See what sync does

The client does not write a log. Print its events while you develop:

```swift
Task { for await event in client.events { print(event) } }
```

## Writes do not reach the server

1. The client syncs: `syncWhileVisible()` runs in a `.task` of a view that is on screen, or you called `start()`.
2. An event `.failed(reason:)` says what went wrong, such as a wrong URL or a token closure that throws. The client tries again by itself.
3. An event `.writeRejected` says that the server does not take the write.
4. A server syncs the collection. One that no server lists stays on the device.
5. A simulator reaches a server on your Mac at `127.0.0.1`. A real iPhone needs the Mac's address, and iOS blocks plain `http://` addresses unless your `Info.plist` allows them.

## Opening the file fails

- **The file is already open.** One client per file. Keep it for as long as the app runs, and close it before you open the file again. An app extension runs on its own, so do not open the same file from a widget.
- **A migration failed.** The error says which SQL is wrong. Never change a migration that users already ran.

## Changes from another device do not appear

- The struct's property names must match the fields on the server. A missing field makes `observe` throw, unless the property is optional.
- The app syncs only while it is on screen. iOS suspends other apps. Writes made before that are safe, and are sent when the app is open again.
- The record may have an unsent change on this device, which wins by default. See [Decide conflicts](conflicts-and-rejected-writes.md#decide-conflicts).
