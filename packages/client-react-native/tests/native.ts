/** Stands in for the native module: records what the package sends, and answers as the engine. */
import type { Ask, EngineEvent, Incoming, NativePullState, Outgoing } from "../src/messages.ts";

type Sent<T extends Outgoing["type"]> = Extract<Outgoing, { type: T }>;

type AppStateListener = (state: string) => void;

let listener: ((message: string) => void) | undefined;
const appListeners = new Set<AppStateListener>();

export const sent: Outgoing[] = [];

export const nativeModule = {
  onMessage: (onMessage: (message: string) => void) => {
    listener = onMessage;
  },
  send: (message: string) => {
    sent.push(JSON.parse(message) as Outgoing);
  },
};

export const appState = {
  currentState: "active" as string | null,
  addEventListener: (_: "change", onChange: AppStateListener) => {
    appListeners.add(onChange);
    return { remove: () => appListeners.delete(onChange) };
  },
};

/** The app goes to the background, or comes back. */
export function showApp(state: string): void {
  for (const onChange of appListeners) onChange(state);
}

export function receive(message: Incoming): void {
  listener!(JSON.stringify(message));
}

/** Lets promises that wait for each other settle. */
export const settle = () => new Promise<void>((done) => setTimeout(done, 0));

/** Takes the oldest message of a type that `matches`, and fails if there is none. */
export async function take<T extends Outgoing["type"]>(
  type: T,
  matches: (message: Sent<T>) => boolean = () => true,
): Promise<Sent<T>> {
  await settle();
  const place = sent.findIndex((message) => message.type === type && matches(message as Sent<T>));
  if (place < 0) throw new Error(`no ${type} in ${JSON.stringify(sent)}`);
  return sent.splice(place, 1)[0] as Sent<T>;
}

export const takeCall = (method: string) => take("call", ({ call }) => call.method === method);

export async function reply(message: { id: number }, value: unknown = null): Promise<void> {
  receive({ type: "reply", id: message.id, value });
  await settle();
}

export async function refuse(message: { id: number }, error: string): Promise<void> {
  receive({ type: "reply", id: message.id, error });
  await settle();
}

export const pullState: NativePullState = {
  available: false,
  hasRemoteData: null,
  caughtUp: false,
  pulled: 0,
  total: null,
  lastPulledAt: null,
};

let lastRequest = 0;

/** The engine's side of an open client. */
export async function opened(states: Record<string, NativePullState> = {}) {
  const open = await take("open");
  await reply(open, states);
  return {
    open,
    emit: async (event: EngineEvent) => {
      receive({ type: "event", client: open.client, event });
      await settle();
    },
    ask: async (ask: Ask) => {
      const request = ++lastRequest;
      receive({ type: "request", client: open.client, request, ask });
      await settle();
      return request;
    },
  };
}
