# ezsync-mobile

The native client for iOS and Android: the `ezsync` crate on a thread of its own, exported to Swift and Kotlin with [UniFFI](https://mozilla.github.io/uniffi-rs/).

| Folder    | What is in it                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------- |
| `src`     | The bridge: async calls, rows as JSON, and callbacks for events, conflicts and tokens                |
| `swift`   | The Swift package `EzSync`. `build.sh` builds the engine for it, and `release.sh` publishes it       |
| `android` | A Gradle build: `client` is the Kotlin library, and `library` adds the engine and what needs Android |

Apps use the Swift and Kotlin libraries, never the generated bindings (`EzSyncFFI`, `org.ezkits.sync.ffi`), which can change in any release. The bindings are not in the repository: both builds generate them.

## Test it

```bash
cargo test -p ezsync-mobile                                        # the bridge
(cd android && ./gradlew :client:test)                              # the Kotlin library, needs a JDK
(cd swift && ./build.sh && swift test)                              # the Swift package, on a Mac
(cd swift/GRDBTests && swift test)                                  # the same inside a GRDB database
(cd android && ./gradlew :library:connectedDebugAndroidTest)        # on a device, also inside a Room database
```

On Linux, tell Swift where the engine is: `LD_LIBRARY_PATH=../../../target/debug swift test -Xlinker -L../../../target/debug`.

To sync two devices of a library through the real Durable Object, run its tests next to the server, from the repository root:

```bash
node packages/sync-durable-object/tests-native/with-server.ts crates/ezsync-mobile/android ./gradlew :client:test
```
