import type { SQL } from 'bun';
import { sql } from 'drizzle-orm';
import { run } from './raw-rows';

/**
 * The kinds of background work a command can create, each waking the
 * worker loops that look for it (ADR 0154). A wake is a lossy hint: it
 * grants nothing and carries no row, so a missed one costs at most a
 * loop's idle back-off cap.
 */
const WORK_KINDS = [
  'round',
  'judging',
  'analysis',
  'rating',
  'billing',
  // A Round's media session was created: the capture worker discovers it now
  // rather than on its next scan (ISSUE-1590).
  'media',
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
/** The one channel; `subscribeWorkWakes` spells it as a literal (lint), tested equal. */
export const WORK_CHANNEL = 'daisy_work';

const isWorkKind = (payload: string): payload is WorkKind =>
  (WORK_KINDS as readonly string[]).includes(payload);

/**
 * Says `kind` work may now be waiting, from the transaction that created
 * it: PostgreSQL delivers a NOTIFY only on commit, never for a rollback.
 */
export async function notifyWork(
  tx: { readonly execute: (query: ReturnType<typeof sql>) => Promise<unknown> },
  kind: WorkKind,
): Promise<void> {
  await run(tx, sql`select pg_notify(${WORK_CHANNEL}, ${kind})`);
}

export type WorkWakeHandlers = {
  readonly onNotify: (kind: WorkKind) => void;
  /**
   * Fires once the LISTEN is acknowledged and after every reconnect:
   * notifications sent while it was down are lost, so every loop looks once.
   */
  readonly onListen: () => void;
};

/** Subscribes to work wakes on a dedicated connection; unknown payloads are dropped. */
export async function subscribeWorkWakes(
  client: SQL,
  handlers: WorkWakeHandlers,
): Promise<{ readonly unlisten: () => Promise<void> }> {
  let closed = false;
  // A literal, as the bind-safety lint rule requires of `listen`; the test
  // pins it to WORK_CHANNEL so the two can never drift apart.
  const subscription = await client.listen(
    'daisy_work',
    (payload: string) => {
      if (!closed && isWorkKind(payload)) handlers.onNotify(payload);
    },
    () => {
      if (!closed) handlers.onListen();
    },
  );
  return {
    async unlisten() {
      if (closed) return;
      closed = true;
      await subscription.unlisten();
    },
  };
}
