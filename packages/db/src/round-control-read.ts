import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { RoundControl } from '@daisy/protocol/runtime';
import { confirmedUntil } from './round-confirmed-audio';
import { postgresInstantMs, query } from './raw-rows';
import type { Tx } from './tx';

/**
 * How close to running out governance must be before a read takes the
 * speakers' confirmed audio with it. Web renews every second to 5 s ahead, so
 * a healthy read never is; a step taken just after the read can still find it
 * run out, so the margin covers that step.
 */
const NEAR_LAPSE_MS = 2_000;

/** The governance row as the database clock read it. */
export type GovernanceRead = {
  readonly nowMs: number;
  readonly governedUntilMs: number;
  readonly lapsedFromMs: number | null;
  readonly lapsedToMs: number | null;
};

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * What web's governance means for one Round (LAUNCH-8.1): only what happened
 * since it launched. Governance that ran out before the launch was never this
 * Round's, and neither was a lapse that began before it. Pure.
 */
export const roundControlOf = (
  read: GovernanceRead | null,
  launchedAtMs: number,
): {
  readonly control: Omit<RoundControl, 'confirmedUntil'>;
  /** A hold may begin, so the speakers' confirmed audio is needed. */
  readonly mayHold: boolean;
} => {
  if (read === null)
    return {
      control: { governedUntil: null, lastLapse: null },
      mayHold: false,
    };
  const governed = read.governedUntilMs > launchedAtMs;
  const lastLapse =
    read.lapsedFromMs !== null &&
    read.lapsedToMs !== null &&
    read.lapsedFromMs > launchedAtMs
      ? { from: iso(read.lapsedFromMs), to: iso(read.lapsedToMs) }
      : null;
  return {
    control: {
      governedUntil: governed ? iso(read.governedUntilMs) : null,
      lastLapse,
    },
    mayHold:
      lastLapse !== null ||
      (governed && read.governedUntilMs - read.nowMs < NEAR_LAPSE_MS),
  };
};

/** Web's governance as a running Round reads it, under its lock. */
export async function readRoundControl(
  tx: Tx,
  round: { readonly id: string; readonly launchedAtMs: number },
): Promise<RoundControl> {
  const [row] = await query(
    tx,
    z.object({
      now: postgresInstantMs,
      governed_until: postgresInstantMs,
      lapsed_from: postgresInstantMs.nullable(),
      lapsed_to: postgresInstantMs.nullable(),
    }),
    sql`
      select clock_timestamp() as now, governed_until, lapsed_from, lapsed_to
      from media_floor_governance`,
  );
  const { control, mayHold } = roundControlOf(
    row
      ? {
          nowMs: row.now,
          governedUntilMs: row.governed_until,
          lapsedFromMs: row.lapsed_from,
          lapsedToMs: row.lapsed_to,
        }
      : null,
    round.launchedAtMs,
  );
  return {
    ...control,
    confirmedUntil: mayHold ? await confirmedUntil(tx, round.id) : null,
  };
}
