# `@ez-kits/sync-client-storage-electron`

One native database, opened by Electron's main process and shared by the app's windows. Needs Electron 40 or newer, and an engine such as [`@ez-kits/sync-client-storage-better-sqlite3`](client-storage-better-sqlite3.md).

```bash
npm install @ez-kits/sync-client-storage-electron \
  @ez-kits/sync-client-storage-better-sqlite3 better-sqlite3
```

Setup walkthrough: [Electron](../guides/electron.md).

| Entry      | Use it in           | Exports                                 |
| ---------- | ------------------- | --------------------------------------- |
| `.`        | a window (renderer) | `createElectronDBStorage`               |
| `/main`    | the main process    | `serveElectronDBStorage`, `isLocalPage` |
| `/preload` | the preload script  | nothing: importing it is enough         |

## `createElectronDBStorage(options?)`

```ts
function createElectronDBStorage(options?: ElectronDBStorageOptions): DBStorage;
```

| Option                 | Type                     | Default     | Description                                                                         |
| ---------------------- | ------------------------ | ----------- | ----------------------------------------------------------------------------------- |
| `key`                  | `string`                 | `"default"` | Windows with the same key share one database. Passed to `open`.                     |
| `dialect`              | `"sqlite" \| "postgres"` | `"sqlite"`  | The dialect of the engine that the main process opens.                              |
| `requestTimeoutMs`     | `number`                 | `10000`     | How long a follower waits for the leader before checking whether it is still there. |
| `transactionTimeoutMs` | `number`                 | `10000`     | An open transaction idle longer than this is rolled back.                           |

`ready` rejects with `DBStorageWorkerError` when the main process does not answer within 10 seconds. That usually means the preload script is not loaded. It also rejects when the main process does not trust the page.

## `serveElectronDBStorage(engine, options?)`

```ts
function serveElectronDBStorage(
  engine: OpenDBEngine<ElectronDBEngineOptions> | DBEngineFactory<ElectronDBEngineOptions>,
  options?: ServeElectronDBStorageOptions,
): () => void;
```

Call it once in the main process, before opening a window. `engine` is an `open` function or `{ open, destroy }`, as for [`startDBStorageWorker`](client-core.md#startdbstorageworkerengine-scope). `open` receives `{ key }` and runs only for the leading window. Without `destroy`, a window cannot delete the database.

| Option      | Type                               | Default       | Description                                                      |
| ----------- | ---------------------------------- | ------------- | ---------------------------------------------------------------- |
| `isTrusted` | `(frame: WebFrameMain) => boolean` | `isLocalPage` | Whether a window's page may use the database. Iframes never may. |

Returns a function that disconnects every window, closes the database and stops serving. Storages in open windows do not recover from it, so call it when the app quits.

## `isLocalPage(frame)`

```ts
function isLocalPage(frame: { url: string }): boolean;
```

`true` for a file, a custom protocol, and `http(s)` on `localhost`, `127.0.0.1` or `[::1]`. `false` for remote websites and for `about:`, `blob:` and `data:` pages.

## Types

`ElectronDBStorageOptions`; from `/main`: `ElectronDBEngineOptions`, `ServeElectronDBStorageOptions`.
