import {
  createWorkerDBStorage,
  type DBDialect,
  type DBStorage,
  type MessageEndpoint,
  type WorkerDBStorageOptions,
} from "@ez-kits/sync-client-core";
import { CONNECT_CHANNEL } from "./protocol";

export interface ElectronDBStorageOptions extends Pick<
  WorkerDBStorageOptions,
  "key" | "requestTimeoutMs" | "transactionTimeoutMs"
> {
  /** The dialect of the engine that the main process opens. Defaults to `"sqlite"`. */
  dialect?: DBDialect;
}

/**
 * Storage for one window (renderer) of an Electron app. The database is opened by
 * `serveElectronDBStorage` in the main process; windows with the same `key` share it, and
 * one of them leads. The window's preload script must load the `preload` entry.
 */
export function createElectronDBStorage(options: ElectronDBStorageOptions = {}): DBStorage {
  return createWorkerDBStorage({ dialect: "sqlite", ...options, worker: connect });
}

/** How long the main process may take to answer before the setup is taken to be wrong. */
const CONNECT_TIMEOUT_MS = 10_000;

type ErrorListener = (event: { message: string }) => void;

/** Open a port to the main process, handed over by the preload script. */
function connect(): MessageEndpoint {
  const { port1, port2 } = new MessageChannel();
  const errorListeners: ErrorListener[] = [];
  const timer = setTimeout(() => {
    const message =
      "the main process did not answer. Load the `preload` entry in this window's preload " +
      "script, and call `serveElectronDBStorage` in the main process.";
    for (const listener of errorListeners) listener({ message });
  }, CONNECT_TIMEOUT_MS);
  const endpoint = {
    onmessage: null as MessageEndpoint["onmessage"],
    postMessage: (message: unknown) => port1.postMessage(message),
    // The storage watches these on a worker, so a port that never connects fails like one.
    addEventListener: (_type: "error", listener: ErrorListener) => {
      errorListeners.push(listener);
    },
    terminate: () => {
      clearTimeout(timer);
      port1.close();
    },
  };
  port1.onmessage = (event) => {
    clearTimeout(timer);
    endpoint.onmessage?.(event);
  };
  window.postMessage(CONNECT_CHANNEL, "*", [port2]);
  return endpoint;
}
