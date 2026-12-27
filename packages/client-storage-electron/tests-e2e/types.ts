import type { DBRole } from "@ez-kits/sync-client-core";

export interface PageState {
  role: DBRole;
  /** What this window's live query shows. */
  titles: string[];
  /** Titles of the rows this window sent to the backend. */
  pushed: string[];
  pending: number;
  /** What the storage reported last. */
  error?: string;
}

/** What the test page exposes to the main process as `window.page`. */
export interface TestPage {
  add(title: string): Promise<void>;
  /** Write in a transaction that never ends. */
  leaveTransactionOpen(): Promise<void>;
  /** Delete the database. */
  destroy(): Promise<void>;
  state(): Promise<PageState>;
}
