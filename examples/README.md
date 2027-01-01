# Examples

Small apps that each show one package. They share one todo list, so the differences stand out. Run any of them with `vp dev` in its folder (the quick start, terminal, Electron, Tauri, iOS, Android and React Native examples have their own commands in their READMEs), after `vp install` at the repository root.

| Example                                                        | Package                                       | Shows                                                       | Backend                         |
| -------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------- | ------------------------------- |
| [quick-start](quick-start)                                     | several                                       | The finished project of the quick start, ready to copy      | none                            |
| [client-drizzle](client-drizzle)                               | `@ez-kits/sync-client-drizzle-adapter`        | The smallest setup: Drizzle tables, live queries and writes | none                            |
| [client-typeorm](client-typeorm)                               | `@ez-kits/sync-client-typeorm-adapter`        | The same with a TypeORM entity                              | none                            |
| [client-react](client-react)                                   | `@ez-kits/sync-client-react`                  | Provider and hooks                                          | none                            |
| [client-vue](client-vue)                                       | `@ez-kits/sync-client-vue`                    | The same with Vue composables                               | none                            |
| [client-svelte](client-svelte)                                 | `@ez-kits/sync-client-svelte`                 | The same with Svelte runes                                  | none                            |
| [client-solid](client-solid)                                   | `@ez-kits/sync-client-solid`                  | The same with Solid signals                                 | none                            |
| [client-storage-sqljs](client-storage-sqljs)                   | `@ez-kits/sync-client-storage-sqljs`          | sql.js saved to IndexedDB, tab roles, deleting the database | none                            |
| [client-storage-sqlite-wasm](client-storage-sqlite-wasm)       | `@ez-kits/sync-client-storage-sqlite-wasm`    | Official SQLite WASM on OPFS                                | none                            |
| [client-storage-wa-sqlite](client-storage-wa-sqlite)           | `@ez-kits/sync-client-storage-wa-sqlite`      | wa-sqlite on OPFS or IndexedDB                              | none                            |
| [client-storage-pglite](client-storage-pglite)                 | `@ez-kits/sync-client-storage-pglite`         | Postgres in the browser with Drizzle's pg dialect           | none                            |
| [client-storage-better-sqlite3](client-storage-better-sqlite3) | `@ez-kits/sync-client-storage-better-sqlite3` | A todo list in the terminal, saved to a native SQLite file  | none                            |
| [client-storage-electron](client-storage-electron)             | `@ez-kits/sync-client-storage-electron`       | A desktop app whose windows share a native SQLite file      | none                            |
| [client-storage-tauri](client-storage-tauri)                   | `@ez-kits/sync-client-storage-tauri`          | The same with Tauri and its Rust plugin                     | none                            |
| [client-core](client-core)                                     | `@ez-kits/sync-client-core`                   | A custom sync adapter, devices, going offline               | in-memory REST API in Vite      |
| [client-conflict-resolution](client-conflict-resolution)       | `@ez-kits/sync-client-conflict-resolution`    | The conflict policies, side by side                         | in-memory REST API in Vite      |
| [client-firebase](client-firebase)                             | `@ez-kits/sync-client-firebase`               | Realtime Database sync                                      | Firebase emulator (needs Java)  |
| [sync-durable-object](sync-durable-object)                     | `@ez-kits/sync-durable-object`                | Live WebSocket sync, server-side validation                 | `wrangler dev`, no account      |
| [ios](ios)                                                     | `EzSync` for Swift                            | A SwiftUI app that works offline                            | `sync-durable-object` example   |
| [android](android)                                             | `org.ez-kits:ezsync-android`                  | The same in Kotlin and Jetpack Compose                      | `sync-durable-object` example   |
| [react-native](react-native)                                   | `@ez-kits/sync-client-react-native`           | The same with Expo and React hooks                          | `sync-durable-object` example   |
| [todo-react-drizzle-firestore](todo-react-drizzle-firestore)   | several                                       | A complete app: React, Drizzle, wa-sqlite and Firestore     | Firestore emulator (needs Java) |
| [todo-react-typeorm-firestore](todo-react-typeorm-firestore)   | several                                       | The same app with TypeORM                                   | Firestore emulator (needs Java) |

The examples with a backend open as two devices: `?device=a` and `?device=b` each have their own local database, as two browsers would.

The Rust crate has its own example: [`crates/ezsync/examples/durable_object.rs`](../crates/ezsync/examples/durable_object.rs).
