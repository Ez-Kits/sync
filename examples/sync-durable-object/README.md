# Example: Cloudflare Durable Objects

Live sync over a WebSocket to a Cloudflare Durable Object, with one SQLite database per user on the server.

Package: [`@ez-kits/sync-durable-object`](../../packages/sync-durable-object)

## What it shows

- `worker/index.ts` is the backend: a `SyncDurableObject` subclass with the same Drizzle table as the browser, and a Worker that checks the token and routes to the user's object.
- The demo token is `<user>.<expiresAt>`. A WebSocket subprotocol cannot hold `:` or spaces; JWTs and Firebase ID tokens are fine.
- `validate` refuses titles over 200 characters for good: the device parks the write instead of retrying it.
- The dev server forwards `/api` to `wrangler dev`, WebSocket included. `vp run deploy` builds the page and deploys both to Cloudflare.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp run dev:worker   # the Worker and the object, on port 8787
vp dev              # the page, in another terminal
```

Run `vp run dev:worker` in one terminal and `vp dev` in another (wrangler runs the object locally, with no Cloudflare account). Open device a and device b side by side: changes arrive live.

## Files

- `worker/index.ts`: the Durable Object and the Worker
- `worker/migrations.ts`: the server's table
- `wrangler.jsonc`: the bindings
- `src/sync.ts`: the client with `createDurableObjectSyncAdapter`
