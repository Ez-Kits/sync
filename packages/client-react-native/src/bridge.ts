import NativeEzSync from "./NativeEzSync.ts";
import { toError } from "./errors.ts";
import type {
  Ask,
  Delivery,
  EngineEvent,
  Failure,
  Incoming,
  Outgoing,
  Request,
  Step,
  StepResult,
} from "./messages.ts";

/** What a client does with what the engine sends it. */
export interface ClientHandler {
  onEvent(event: EngineEvent): void;
  onAsk(ask: Ask, request: EngineRequest): void;
}

/** Something the engine waits for. Only the first answer counts. */
export interface EngineRequest {
  answer(value?: unknown): void;
  fail(failure: Failure): void;
  deliver(delivery: Delivery): void;
  /** The server has these writes of a push. */
  accept(writes: string[]): Promise<void>;
  /** The next statement of a transaction, or `null` to commit. Rejects to roll back. */
  step(last: StepResult): Promise<Step | null>;
  /** Called once, when the request is over: answered, or not waited for any more. */
  onEnd: (() => void) | undefined;
}

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const clients = new Map<string, ClientHandler>();
const waiting = new Map<number, Waiting>();
const requests = new Map<number, EngineRequest>();
let isListening = false;
let lastId = 0;

function send(message: Outgoing): void {
  if (!NativeEzSync) {
    throw new Error(
      "ez_sync: the native part of @ez-kits/sync-client-react-native is not in this app. " +
        "Build the app again after installing the package. Expo Go cannot load it: use a " +
        "development build.",
    );
  }
  const text = JSON.stringify(message);
  if (!isListening) {
    isListening = true;
    NativeEzSync.onMessage((received) => receive(JSON.parse(received) as Incoming));
  }
  NativeEzSync.send(text);
}

/** Send a message that gets a reply. */
export async function request(message: Request): Promise<unknown> {
  const id = ++lastId;
  // First, as it throws for a value that JSON cannot hold.
  send({ ...message, id });
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}

/** Get the events and requests of a client. Returns its name for messages. */
export function connect(handler: ClientHandler): { name: string; disconnect: () => void } {
  const name = String(++lastId);
  clients.set(name, handler);
  return { name, disconnect: () => clients.delete(name) };
}

function receive(message: Incoming): void {
  switch (message.type) {
    case "reply": {
      const { resolve, reject } = waiting.get(message.id)!;
      waiting.delete(message.id);
      if (message.error === undefined) resolve(message.value);
      else reject(new Error(message.error));
      break;
    }
    case "event":
      clients.get(message.client)?.onEvent(message.event);
      break;
    case "request":
      ask(message.client, message.request, message.ask);
      break;
    case "cancel":
      end(message.request);
  }
}

function end(id: number): boolean {
  const ended = requests.get(id);
  requests.delete(id);
  ended?.onEnd?.();
  return ended !== undefined;
}

function ask(client: string, id: number, asked: Ask): void {
  const engineRequest: EngineRequest = {
    answer: (value) => {
      if (end(id)) send({ type: "answer", request: id, value });
    },
    fail: (error) => {
      if (end(id)) send({ type: "answer", request: id, error });
    },
    deliver: (delivery) => {
      if (requests.has(id)) send({ type: "deliver", request: id, delivery });
    },
    accept: async (writes) => {
      await request({ type: "accept", request: id, writes });
    },
    step: async (last) => (await request({ type: "step", request: id, ...last })) as Step | null,
    onEnd: undefined,
  };
  requests.set(id, engineRequest);
  const handler = clients.get(client);
  if (handler) handler.onAsk(asked, engineRequest);
  else engineRequest.fail({ message: "ez_sync: the client is closed" });
}

/** Runs the app's code for the engine, and answers with its result or its error. */
export async function answerWith(
  engineRequest: EngineRequest,
  run: () => unknown,
  describe: (error: unknown) => Failure = (error) => ({ message: toError(error).message }),
): Promise<void> {
  try {
    engineRequest.answer(await run());
  } catch (error) {
    engineRequest.fail(describe(error));
  }
}
