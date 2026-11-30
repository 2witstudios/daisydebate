import { createAppError } from '@daisy/errors';
import { sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { requireLeaseMs, leaseExpiresIn, leaseTokenDigest } from './lease';
import { run, query, isUniqueViolation } from './raw-rows';
import type { mailJobColumns } from './schema/columns';
import { inTransaction, type TxOpener, type TxSource, type Tx } from './tx';
import { z } from 'zod';

/** A table that carries the mail job recipe's columns. */
type MailJobTable = PgTable &
  Record<keyof ReturnType<typeof mailJobColumns>, PgColumn>;

/** How a held mail job ends, or that it waits for another attempt. */
export type MailJobOutcome<ErrorCode extends string> =
  | { readonly kind: 'sent' }
  | {
      readonly kind: 'retry';
      readonly errorCode: 'delivery' | 'delivery-unknown';
      readonly nextAttemptAt: string;
    }
  | { readonly kind: 'failed' | 'cancelled'; readonly errorCode: ErrorCode };

export type MailJobClaimInput = {
  readonly limit: number;
  readonly leaseMs: number;
  /** A job claimed this many times already is not sent again: it ends failed. */
  readonly maxAttempts: number;
  readonly nextToken: () => string;
};

/** One claimed job's row as the table describes it, and its lease's bearer token. */
type Claimed<Row> = { readonly row: Row; readonly token: string };

const MAX_CLAIM = 50;
/** No retry policy needs more; a larger cap is a caller's mistake. */
const MAX_ATTEMPT_CAP = 1000;

/**
 * The one writer of a queued mail job's lifecycle, for any table built from
 * `mailJobColumns` (ADR 0075, ADR 0124): queued, leased by one worker at a
 * time, and ended sent, failed or cancelled. The lease, completion and
 * cancellation instants are the database's clock at the write; a retry's
 * next attempt is the instant its caller's backoff names. `unknownAfterLapse` names the jobs whose lapsed lease
 * may have reached the provider: such a job says `delivery-unknown` from then
 * on, whatever ends it short of a confirmed send.
 */
export const mailQueue = (
  table: MailJobTable,
  options: { readonly unknownAfterLapse: SQL },
) => {
  /** An earlier send that may have landed stays unknown under any later reason. */
  const keptUnknown = (code: string) =>
    sql`case when last_error_code = 'delivery-unknown' then 'delivery-unknown' else ${code} end`;
  /** The same, for a job taken from a holder that never settled it. */
  const unknownIfHeld = (code: string | SQL) =>
    sql`case when last_error_code = 'delivery-unknown' or (state = 'leased' and (${options.unknownAfterLapse}))
      then 'delivery-unknown' else ${code} end`;
  return {
    /**
     * Leases the due jobs and the lapsed leases, oldest first, each to one
     * worker (`FOR UPDATE SKIP LOCKED`). A job already claimed `maxAttempts`
     * times ends failed here instead, so a worker that keeps dying after its
     * claim cannot hold a job in the queue for ever. Its last holder never
     * settled and may only be slow, so such a job ends `delivery-unknown`.
     */
    claimDue: <Row extends z.ZodType>(
      database: TxOpener,
      input: MailJobClaimInput,
      returning: SQL,
      rowSchema: Row,
    ): Promise<readonly Claimed<z.output<Row>>[]> => {
      requireLeaseMs(input.leaseMs);
      for (const [value, most] of [
        [input.limit, MAX_CLAIM],
        [input.maxAttempts, MAX_ATTEMPT_CAP],
      ] as const)
        if (!Number.isSafeInteger(value) || value < 1 || value > most)
          throw createAppError('VALIDATION');
      return inTransaction(database, async (tx) => {
        const due = await query(
          tx,
          z.object({ id: z.string(), spent: z.boolean() }),
          sql`select id, attempts >= ${input.maxAttempts} as spent from ${table}
            where (state = 'queued' and next_attempt_at <= clock_timestamp())
               or (state = 'leased' and lease_expires_at <= clock_timestamp())
            order by next_attempt_at, id
            limit ${input.limit}
            for update skip locked`,
        );
        const claims: Claimed<z.output<Row>>[] = [];
        for (const { id, spent } of due) {
          if (spent) {
            await run(
              tx,
              sql`update ${table} set
                last_error_code = case when state = 'leased' or last_error_code = 'delivery-unknown'
                  then 'delivery-unknown' else 'delivery' end,
                state = 'failed', completed_at = clock_timestamp(),
                lease_token_digest = null, lease_expires_at = null
              where id = ${id}`,
            );
            continue;
          }
          const token = input.nextToken();
          const [row] = await query(
            tx,
            rowSchema,
            sql`update ${table} set
                last_error_code = ${unknownIfHeld(sql`last_error_code`)},
                state = 'leased', attempts = attempts + 1,
                lease_token_digest = ${leaseTokenDigest(token)},
                lease_expires_at = ${leaseExpiresIn(input.leaseMs)}
              where id = ${id}
              returning ${returning}`,
          );
          if (row === undefined)
            throw createAppError('INVARIANT', 'Claimed mail job is missing');
          claims.push({ row, token });
        }
        return claims;
      });
    },
    /** False when the lease lapsed and another worker may now hold the job. */
    settle: async <ErrorCode extends string>(
      database: Tx,
      input: {
        readonly id: string;
        readonly token: string;
        readonly outcome: MailJobOutcome<ErrorCode>;
      },
    ): Promise<boolean> => {
      const { outcome } = input;
      const moved =
        outcome.kind === 'retry'
          ? sql`state = 'queued', last_error_code = ${keptUnknown(outcome.errorCode)},
              next_attempt_at = ${outcome.nextAttemptAt}::timestamptz`
          : sql`state = ${outcome.kind}, completed_at = clock_timestamp(),
              last_error_code = ${outcome.kind === 'sent' ? sql`null` : keptUnknown(outcome.errorCode)}`;
      const settled = await query(
        database,
        z.object({ id: z.string() }),
        sql`update ${table} set ${moved}, lease_token_digest = null, lease_expires_at = null
          where id = ${input.id} and state = 'leased'
            and lease_token_digest = ${leaseTokenDigest(input.token)}
          returning id`,
      );
      return settled.length === 1;
    },
    /**
     * Puts a held job back in the queue until `until`, as if it had never
     * been claimed: no attempt is spent and no error is recorded. Its holder
     * chose to wait, not failed. False when the lease lapsed.
     */
    postpone: async (
      database: Tx,
      input: {
        readonly id: string;
        readonly token: string;
        readonly until: string;
      },
    ): Promise<boolean> => {
      const moved = await query(
        database,
        z.object({ id: z.string() }),
        sql`update ${table} set state = 'queued', attempts = attempts - 1,
            next_attempt_at = ${input.until}::timestamptz,
            lease_token_digest = null, lease_expires_at = null
          where id = ${input.id} and state = 'leased'
            and lease_token_digest = ${leaseTokenDigest(input.token)}
          returning id`,
      );
      return moved.length === 1;
    },
    /**
     * What a member's jobs in this table have spent of a daily ceiling
     * since `since` (LAUNCH-11), for a table whose jobs name their member
     * by `user_id`. `sent`: sent, or ended after a send that may have
     * reached the provider (`delivery-unknown`). `held`: under a live lease
     * by a worker other than the caller, which may be sending now; `except`
     * names the caller's own held jobs, which it decides one at a time.
     */
    countSpent: async (
      database: TxSource,
      input: {
        readonly userId: string;
        readonly since: string;
        readonly except: readonly string[];
      },
    ): Promise<{ readonly sent: number; readonly held: number }> => {
      const [row] = await query(
        database,
        z.object({ sent: z.coerce.number(), held: z.coerce.number() }),
        sql`select
            count(*) filter (where (state='sent' or last_error_code='delivery-unknown')
              and state<>'leased' and completed_at>${input.since}::timestamptz) as sent,
            count(*) filter (where state='leased' and lease_expires_at>clock_timestamp()
              and id not in (select jsonb_array_elements_text(${JSON.stringify(input.except)}::text::jsonb))) as held
          from ${table} where user_id=${input.userId}`,
      );
      return { sent: row?.sent ?? 0, held: row?.held ?? 0 };
    },
    /**
     * Cancels the jobs of `owed` that have not ended, held or not: what they
     * were for no longer stands. A provider request already in flight cannot
     * be recalled, so a held job ends `delivery-unknown`.
     */
    cancelOwed: async (tx: Tx, owed: SQL): Promise<void> => {
      await run(
        tx,
        sql`update ${table} set
          last_error_code = ${unknownIfHeld('not-owed')},
          state = 'cancelled', completed_at = clock_timestamp(),
          lease_token_digest = null, lease_expires_at = null
        where state in ('queued', 'leased') and (${owed})`,
      );
    },
  };
};

/**
 * Runs a held job's postponement again once when it lost a race for its
 * member's one queued place: putting a job back can meet a job owed while it
 * was held, and the second attempt reads that job and joins it instead.
 */
export const retriedOnceIfQueuedMeanwhile = async <T>(
  attempt: () => Promise<T>,
): Promise<T> => {
  try {
    return await attempt();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return attempt();
  }
};
