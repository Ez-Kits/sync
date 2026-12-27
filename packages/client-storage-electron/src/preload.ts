// Runs in the preload script, which may be sandboxed: it can only require `electron`.
import { ipcRenderer } from "electron";
import { CONNECT_CHANNEL } from "./protocol";

// `contextBridge` cannot carry a MessagePort, so the page posts it to its own window.
window.addEventListener("message", (event) => {
  if (event.source !== window || event.data !== CONNECT_CHANNEL) return;
  ipcRenderer.postMessage(CONNECT_CHANNEL, null, [...event.ports]);
});
