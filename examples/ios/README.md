# Example: iOS

A todo list in SwiftUI that works offline and syncs with a Durable Object.

Library: [`EzSync`](../../crates/ezsync-mobile/swift)

## What it shows

- `TodosApp.swift` opens one client for the whole app and syncs while the app is on screen.
- `TodoList.swift` shows a live list. Changes from other devices arrive by themselves.
- Stop the server, add some todos, and start it again: the app counts the writes that wait, then sends them.

## Run it

You need a Mac with Xcode, Rust, and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`). Build the library from this repository:

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios aarch64-apple-darwin x86_64-apple-darwin
./crates/ezsync-mobile/swift/build.sh release
```

Start the server of the [Durable Object example](../sync-durable-object):

```bash
cd examples/sync-durable-object && vp run dev:worker
```

Then make the Xcode project in this folder, open it and run it in a simulator:

```bash
xcodegen && open Todos.xcodeproj
```

Run it in two simulators to see them sync.
