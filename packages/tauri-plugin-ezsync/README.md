# tauri-plugin-ezsync

Native SQLite storage for [EzSync](https://github.com/Ez-Kits/sync) in [Tauri](https://tauri.app) 2 apps. The windows of your app share one database file. The sync engine, your ORM and your sync adapter run in the page, as in a browser app.

| Platform | Supported |
| -------- | --------- |
| Linux    | ✓         |
| Windows  | ✓         |
| macOS    | ✓         |
| Android  | x         |
| iOS      | x         |

## Install

```sh
cargo add tauri-plugin-ezsync --manifest-path src-tauri/Cargo.toml
npm install @ez-kits/tauri-plugin-ezsync
```

## Usage

Register the plugin:

```rust,ignore
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_ezsync::init())
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
```

Allow your windows to use it, in `src-tauri/capabilities/default.json`:

```json
{
  "identifier": "default",
  "windows": ["*"],
  "permissions": ["core:default", "ezsync:default"]
}
```

Then create the storage in the page with the JavaScript guest bindings:

```ts
import { createTauriDBStorage } from "@ez-kits/tauri-plugin-ezsync";

const dbStorage = createTauriDBStorage({ filename: "my-app.db", migrate });
```

See the [Tauri guide](https://github.com/Ez-Kits/sync/blob/main/docs/guides/tauri.md) for the whole setup.

## Where the files are

Databases are in the app's data folder. Choose another one with `Builder::new().directory(path).build()`. A page can only name files directly in that folder.
