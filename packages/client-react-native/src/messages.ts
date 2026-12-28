/**
 * What the app and the engine send each other. The other end is
 * `crates/ezsync-mobile/src/bridge.rs`.
 */
import type { ChangeEvent, SyncEvent } from "./types.ts";

export type LocalWrite =
  | { type: "insert" | "update"; collection: string; row: object }
  | { type: "delete"; collection: string; key: unknown };

export type Call =
  | { method: "start" | "pause" | "pushNow" | "retryRejected" | "close" }
  | { method: "write"; writes: LocalWrite[] }
  | { method: "get"; collection: string; key: unknown }
  | { method: "all"; collection: string }
  | { method: "pendingCount" | "rejectedIds" }
  | { method: "discard"; writeId: string };

export interface OpenConfig {
  database: string | null;
  collections: { name: string; key: readonly string[] }[];
  servers: (
    | { kind: "durableObject"; collections?: readonly string[]; url: string }
    | { kind: "custom"; collections?: readonly string[]; keepsRevisions: boolean }
  )[];
  resolves: boolean;
}

export type Delivery =
  | {
      kind: "commit";
      changes: readonly ChangeEvent[];
      checkpoints: Record<string, string>;
      preview: boolean;
    }
  | { kind: "caughtUp"; collections?: readonly string[] }
  | { kind: "previewed"; collection: string; hasData: boolean }
  | { kind: "count"; collection: string; total: number };

/** Why the app could not do what the engine asked. */
export interface Failure {
  message: string;
  permanent?: boolean;
  events?: readonly ChangeEvent[];
}

/** Messages that get a reply. */
export type Request =
  | ({ type: "open"; client: string } & OpenConfig)
  | { type: "call"; client: string; call: Call }
  | { type: "accept"; request: number; writes: string[] };

export type Outgoing =
  | (Request & { id: number })
  | { type: "answer"; request: number; value?: unknown; error?: Failure }
  | { type: "deliver"; request: number; delivery: Delivery };

export interface NativePullState {
  available: boolean;
  hasRemoteData: boolean | null;
  caughtUp: boolean;
  pulled: number;
  total: number | null;
  lastPulledAt: number | null;
}

export type EngineEvent =
  | SyncEvent
  | { type: "outboxChanged" | "missed" }
  | { type: "pullProgress"; collection: string; state: NativePullState };

/** What the engine needs from the app. `server` is a place in the client's list. */
export type Ask =
  | { kind: "token"; server: number }
  | { kind: "resolve"; remote: NativeChange; local: Record<string, unknown> | null }
  | {
      kind: "pull";
      server: number;
      collections: string[];
      checkpoints: Record<string, string>;
    }
  | { kind: "push"; server: number; clientId: string; events: ChangeEvent[] };

export interface NativeChange {
  type: "create" | "update" | "delete";
  collection: string;
  recordId: string;
  data?: Record<string, unknown>;
}

export type Incoming =
  | { type: "reply"; id: number; value?: unknown; error?: string }
  | { type: "event"; client: string; event: EngineEvent }
  | { type: "request"; client: string; request: number; ask: Ask }
  | { type: "cancel"; request: number };
