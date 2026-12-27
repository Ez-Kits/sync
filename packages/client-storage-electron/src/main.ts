import {
  type DBEngineFactory,
  type DBStorageWorkerScope,
  type OpenDBEngine,
  serializeError,
  startDBStorageWorker,
} from "@ez-kits/sync-client-core";
import { ipcMain, type IpcMainEvent, type MessagePortMain, type WebFrameMain } from "electron";
import { CONNECT_CHANNEL } from "./protocol";

/** What the main process knows about the database a window asks for. */
export interface ElectronDBEngineOptions {
  /** The `key` the window passed to `createElectronDBStorage`. Do not use it as a path unchecked. */
  key: string;
}

export interface ServeElectronDBStorageOptions {
  /**
   * Whether a window's page may use the database. Only called for a window's main frame, never
   * for an iframe. Defaults to {@link isLocalPage}.
   */
  isTrusted?: (frame: WebFrameMain) => boolean;
}

/**
 * Serve the storages that windows create with `createElectronDBStorage`. Call it once in the
 * main process, before opening a window. `open` runs only for the leading window, so put
 * migrations there. Returns a function that disconnects every window and stops serving.
 */
export function serveElectronDBStorage(
  engine: OpenDBEngine<ElectronDBEngineOptions> | DBEngineFactory<ElectronDBEngineOptions>,
  options: ServeElectronDBStorageOptions = {},
): () => void {
  const { isTrusted = isLocalPage } = options;
  // Also keeps the ports from being garbage collected while their windows are open.
  const connections = new Map<MessagePortMain, () => void>();

  const onConnect = (event: IpcMainEvent) => {
    const [port] = event.ports;
    if (!port) return;
    const frame = event.senderFrame;
    if (!frame || frame.parent || !isTrusted(frame)) {
      const error = new Error(`This page may not use the database: ${frame?.url}`);
      port.postMessage({ t: "error", error: serializeError(error) });
      port.close();
      return;
    }
    connections.set(port, connect(engine, port));
    // The window closed, reloaded, navigated or crashed, or its storage was closed.
    port.on("close", () => {
      connections.get(port)?.();
      connections.delete(port);
    });
  };

  ipcMain.on(CONNECT_CHANNEL, onConnect);
  return () => {
    ipcMain.off(CONNECT_CHANNEL, onConnect);
    for (const [port, disconnect] of connections) {
      disconnect();
      port.close();
    }
    connections.clear();
  };
}

/** Run one storage node for a window's port. Returns a function that closes the node. */
function connect(
  engine: OpenDBEngine<ElectronDBEngineOptions> | DBEngineFactory<ElectronDBEngineOptions>,
  port: MessagePortMain,
): () => void {
  let connected = true;
  const scope: DBStorageWorkerScope = {
    onmessage: null,
    postMessage: (message) => {
      if (connected) port.postMessage(message);
    },
    navigator,
    BroadcastChannel: BroadcastChannel as unknown as DBStorageWorkerScope["BroadcastChannel"],
  };
  startDBStorageWorker(engine, scope);
  const receive = (data: unknown) => scope.onmessage?.({ data } as MessageEvent);
  port.on("message", ({ data }) => {
    // The engine's options are the main process's business, never the page's.
    receive(data?.t === "init" ? { ...data, engineOptions: { key: data.key } } : data);
  });
  port.start();
  return () => {
    connected = false;
    // Releases leadership, or lets the leader roll back what this window left open.
    receive({ t: "close", id: 0 });
  };
}

/**
 * Whether the page ships with the app: a file or a custom protocol. `http(s)` pages count only
 * on this machine, for a development server.
 */
export function isLocalPage(frame: Pick<WebFrameMain, "url">): boolean {
  if (!URL.canParse(frame.url)) return false;
  const { protocol, hostname } = new URL(frame.url);
  switch (protocol) {
    case "http:":
    case "https:":
      return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
    // A remote website can create these.
    case "about:":
    case "blob:":
    case "data:":
      return false;
    default:
      return true;
  }
}
