import { createAppError } from '@daisy/errors';
import type { FlagSnapshot } from '@daisy/protocol/flags';
import { lockFlags } from './flags-lock';
import { readFlagSnapshot } from './flags-read';
import type { Tx } from './tx';

/** Trusted catalogue closure and a synchronous pure decision, not transaction callbacks. */
export type ReleaseAdmission = {
  readonly keys: readonly string[];
  readonly decide: (snapshot: FlagSnapshot, now: number) => boolean;
};

/**
 * Call after the canonical account fence and other blocking locks, in the
 * READ COMMITTED transaction that inserts the new intent. Persist admittedAt;
 * hold this shared transaction lock through commit, with no external I/O.
 * Already admitted attempts recover through their owner's separate contract.
 */
export async function requireFlagAdmission(
  tx: Tx,
  accountId: string,
  policy: ReleaseAdmission,
  refuse: () => Error = () => createAppError('NOT_FOUND'),
): Promise<{ readonly admittedAt: string }> {
  const { admitted, decidedAt } = await decideFlagAdmission(
    tx,
    accountId,
    policy,
  );
  if (!admitted) throw refuse();
  return { admittedAt: decidedAt };
}

/**
 * The same admission decided and returned instead of refused, for a release
 * a transaction records as a fact rather than requires (BOTI-6). Same order,
 * lock and post-lock snapshot as `requireFlagAdmission`.
 */
export async function decideFlagAdmission(
  tx: Tx,
  accountId: string,
  policy: ReleaseAdmission,
): Promise<{ readonly admitted: boolean; readonly decidedAt: string }> {
  await lockFlags(tx, 'read');
  // A separate statement after lock acquisition sees completed disables and expiry.
  const { snapshot, now } = await readFlagSnapshot(tx, accountId, policy.keys);
  return {
    admitted: policy.decide(snapshot, now) === true,
    decidedAt: new Date(now).toISOString(),
  };
}
