import type { EngineTransport } from "./ezsync.ts";

/** The sync server over HTTP, carrying the Durable Object protocol's message bodies. */
export function httpTransport(baseUrl: string): EngineTransport {
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`server answered ${response.status}`);
    return response.json();
  };
  return { push: (r) => post("/push", r), pull: (r) => post("/pull", r) };
}
