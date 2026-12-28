# Example: Android

A todo list in Kotlin and Jetpack Compose that works offline and syncs with a Durable Object.

Library: [`ezsync-android`](../../crates/ezsync-mobile/android)

## What it shows

- `TodosApp.kt` opens one client for the whole app and syncs while the app is on screen.
- `MainActivity.kt` shows a live list. Changes from other devices arrive by themselves.
- Turn on airplane mode, add some todos, and turn it off again: the app counts the writes that wait, then sends them.

## Run it

You need Rust, the Android SDK with NDK 29.0.14206865, an emulator, and `cargo install cargo-ndk`. Build the library from this repository:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
cd crates/ezsync-mobile/android && ./gradlew publishToMavenLocal
```

Start the server of the [Durable Object example](../sync-durable-object):

```bash
cd examples/sync-durable-object && vp run dev:worker
```

Then install the app from this folder:

```bash
./gradlew :app:installDebug
```

Open it in two emulators to see them sync.
