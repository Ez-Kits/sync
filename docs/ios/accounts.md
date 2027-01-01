---
title: Accounts on iOS
sidebarTitle: Accounts
description: Sign in, sign out, and keep one database for each user.
---

Ez Sync does not sign users in. Use the auth SDK of your choice, and give its token to the server you sync with. Each user gets a database file of their own, so that one user never sees or sends the rows of another.

## Open the user's database

Put the user's id in the file name, and open the client after sign-in:

```swift file=Session.swift
import EzSync
import Foundation

@MainActor
final class Session: ObservableObject {
    @Published private(set) var client: SyncClient?
    @Published private(set) var problem: String?

    func signedIn(_ user: User) async {
        do {
            client = try await SyncClient.open(
                .file("todos-\(user.id).db"),
                collections: [Todo.self],
                servers: [
                    DurableObject(url: URL(string: "https://my-app.example.com/api/sync")!) {
                        try await user.idToken()  // your auth SDK, which keeps it fresh
                    }
                ]
            )
        } catch {
            problem = error.localizedDescription
        }
    }

    func signedOut() async {
        await client?.close()
        client = nil
    }
}
```

`User` is your auth SDK's type. Show the sign-in screen while `client` is `nil`, and give the client to your views when it is there.

## Sign out

`close()` stops syncing and closes the file. The file stays on the device, with the writes that were not sent yet. They are sent the next time this user signs in.

Close the old client before you open the next user's. Views that still use a closed client get errors, so take them off the screen first.

## Delete the user's data on sign-out

There is no call for this. Close the client, and delete its files:

```swift
func deleteDatabase(named name: String) throws {
    let folder = try FileManager.default.url(
        for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    for file in [name, "\(name)-wal", "\(name)-shm"] {
        let url = folder.appendingPathComponent(file)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
}
```

This also deletes writes that were never sent. Check `pendingWrites` first, and ask the user if it is not zero.

## When the token runs out

Ez Sync asks your closure for a token each time it connects, and again when the server says that the old one ran out. If the closure throws, it tries again later. Writes that the server rejected while the user was signed out are sent again with `client.retryRejected()`.
