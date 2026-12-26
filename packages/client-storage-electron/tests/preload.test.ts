import { afterEach, expect, test, vi } from "vite-plus/test";
import { CONNECT_CHANNEL } from "../src/protocol";

const postMessage = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { postMessage } }));

afterEach(() => vi.unstubAllGlobals());

test("hands the page's port to the main process, and nothing else", async () => {
  const page = new EventTarget();
  vi.stubGlobal("window", page);
  await import("../src/preload");

  const { port1, port2 } = new MessageChannel();
  const send = (data: unknown, source: unknown) =>
    page.dispatchEvent(Object.assign(new Event("message"), { data, source, ports: [port2] }));

  send("something else", page);
  send(CONNECT_CHANNEL, "an iframe");
  expect(postMessage).not.toHaveBeenCalled();
  send(CONNECT_CHANNEL, page);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(CONNECT_CHANNEL, null, [port2]);
  port1.close();
});
