/**
 * Just enough of Cloudflare to run a Worker and its Durable Objects in a page:
 * SQLite storage (sql.js), sockets, and an address that leads to the Worker.
 */
import initSqlJs, { type SqlValue } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";

type Row = Record<string, SqlValue>;

class ServerSocket {
  attachment: unknown = null;
  readonly other: { receive(data: string): void; closed(code: number, reason: string): void };
  constructor(other: ServerSocket["other"]) {
    this.other = other;
  }
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
  send(data: string) {
    setTimeout(() => this.other.receive(data));
  }
  close(code = 1000, reason = "") {
    setTimeout(() => this.other.closed(code, reason));
  }
}

/** The browser's end of a pair. The class below hands its events on. */
class ClientEnd {
  page: PageSocket | undefined;
  receive(data: string) {
    this.page?.dispatchEvent(new MessageEvent("message", { data }));
  }
  closed(code: number, reason: string) {
    this.page?.finish(code, reason);
  }
}
class Pair {
  readonly 0 = new ClientEnd();
  readonly 1 = new ServerSocket(this[0]);
}
class AutoResponse {
  readonly request: string;
  readonly response: string;
  constructor(request: string, response: string) {
    this.request = request;
    this.response = response;
  }
}

type ObjectClass = new (ctx: never, env: never) => {
  fetch(request: Request): Promise<Response>;
  webSocketMessage(socket: never, message: string): Promise<void> | void;
};
type Running = { object: InstanceType<ObjectClass>; context: Context };

/** What an object gets as `this.ctx`. */
class Context {
  readonly sockets = new Set<ServerSocket>();
  auto: AutoResponse | undefined;
  ready: Promise<unknown> = Promise.resolve();
  readonly storage;
  constructor(db: InstanceType<Awaited<ReturnType<typeof initSqlJs>>["Database"]>) {
    let depth = 0;
    this.storage = {
      sql: {
        exec(query: string, ...values: SqlValue[]) {
          const statement = db.prepare(query);
          statement.bind(values);
          const rows: SqlValue[][] = [];
          while (statement.step()) rows.push(statement.get());
          const names = statement.getColumnNames();
          statement.free();
          const cursor = <T>(items: T[]) => Object.assign(items.values(), { toArray: () => items });
          const objects = rows.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index]])) as Row);
          return Object.assign(cursor(objects), { raw: () => cursor(rows) });
        },
      },
      transactionSync<T>(run: () => T): T {
        const name = `level_${depth++}`;
        db.run(`SAVEPOINT ${name}`);
        try {
          const result = run();
          db.run(`RELEASE ${name}`);
          return result;
        } catch (error) {
          db.run(`ROLLBACK TO ${name}`);
          db.run(`RELEASE ${name}`);
          throw error;
        } finally {
          depth--;
        }
      },
    };
  }
  setWebSocketAutoResponse(pair: AutoResponse) {
    this.auto = pair;
  }
  blockConcurrencyWhile(run: () => Promise<unknown>) {
    this.ready = run();
    return this.ready;
  }
  acceptWebSocket(socket: ServerSocket) {
    this.sockets.add(socket);
  }
  getWebSockets() {
    return [...this.sockets];
  }
}

/**
 * A request whose headers a page may set itself. A browser's own `Request`
 * drops the ones that belong to sockets.
 */
const requestTo = (url: string | URL, { method = "GET", headers, body }: RequestInit = {}) =>
  ({
    url: String(url),
    method,
    headers: new Headers(headers),
    body,
    json: async () => JSON.parse(String(body)),
  }) as unknown as Request;

const workers = new Map<string, (request: Request) => Promise<Response>>();
const ends = new WeakMap<Response, ClientEnd>();
const owners = new WeakMap<ClientEnd, { server: ServerSocket; running: Running }>();

/** Runs the Worker at `address`, with one binding for its object class. */
export function deploy(
  address: string,
  worker: { fetch(request: never, env: never): Promise<Response> },
  binding: string,
  Class: unknown,
) {
  const objects = new Map<string, Promise<Running>>();
  const open = async (): Promise<Running> => {
    const SQL = await initSqlJs({ locateFile: () => wasmUrl });
    const db = new SQL.Database();
    db.run("PRAGMA foreign_keys = ON");
    const context = new Context(db);
    const object = new (Class as ObjectClass)(context as never, {} as never);
    await context.ready;
    return { object, context };
  };
  const running = (name: string) => {
    if (!objects.has(name)) objects.set(name, open());
    return objects.get(name)!;
  };
  const env = {
    [binding]: {
      getByName: (name: string) => ({
        async fetch(url: URL, init: RequestInit) {
          const item = await running(name);
          const response = await item.object.fetch(requestTo(url, init));
          const end = ends.get(response);
          if (end) for (const server of item.context.sockets) if (server.other === end) owners.set(end, { server, running: item });
          return response;
        },
      }),
    },
  };
  workers.set(address, (request) => worker.fetch(request as never, env as never));
  return {
    /** The object itself, as a demo's own look inside. */
    object: async (name: string) => (await running(name)).object,
  };
}

const workerFor = (url: string) => [...workers].find(([address]) => url.startsWith(address))?.[1];

class PageSocket extends EventTarget {
  readyState = 0;
  private end: ClientEnd | undefined;
  constructor(url: string | URL, protocols: string[] = []) {
    super();
    void this.connect(String(url), protocols);
  }
  private async connect(url: string, protocols: string[]) {
    const headers = { Upgrade: "websocket", "Sec-WebSocket-Protocol": protocols.join(", ") };
    const response = await workerFor(url)!(requestTo(url, { headers }));
    this.end = ends.get(response);
    if (!this.end) return this.finish(1006, "");
    this.end.page = this;
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  send(data: string) {
    const { server, running } = owners.get(this.end!)!;
    const { auto } = running.context;
    if (data === auto?.request) return server.send(auto.response);
    setTimeout(() => void running.object.webSocketMessage(server as never, data));
  }
  close(code = 1000) {
    const owner = this.end && owners.get(this.end);
    if (owner) owner.running.context.sockets.delete(owner.server);
    this.finish(code, "");
  }
  finish(code: number, reason: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code, reason }));
  }
}

const realFetch = globalThis.fetch;
const RealSocket = globalThis.WebSocket;
const RealResponse = globalThis.Response;
Object.assign(globalThis, {
  WebSocketPair: Pair,
  WebSocketRequestResponsePair: AutoResponse,
  WebSocket: function (url: string | URL, protocols: string[]) {
    return workerFor(String(url)) ? new PageSocket(url, protocols) : new RealSocket(url, protocols);
  },
  fetch: (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return workerFor(url)?.(requestTo(url, init)) ?? realFetch(input, init);
  },
  // A browser refuses to make a response that switches protocols.
  Response: class extends RealResponse {
    static [Symbol.hasInstance](value: unknown) {
      return RealResponse[Symbol.hasInstance](value);
    }
    constructor(body?: BodyInit | null, init: ResponseInit & { webSocket?: ClientEnd } = {}) {
      super(body, init.status === 101 ? { headers: init.headers } : init);
      if (init.webSocket) ends.set(this, init.webSocket);
    }
  },
});
