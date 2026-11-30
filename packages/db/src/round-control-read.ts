import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { RoundControl } from '@daisy/protocol/runtime';
import { confirmedUntil } from './round-confirmed-audio';
import { postgresInstantMs, query } from './raw-rows';
import type { Tx } from './tx';

/** Governance as the database clock read it, and every lapse it recorded. */
export type GovernanceRead = {
  readonly nowMs: number;
  readonly governedUntilMs: number;
  readonly lapses: readonly {
    readonly fromMs: number;
    readonly toMs: number;
  }[];
};

/** A lapse as this Round reads it, and whether a hold may still begin from it. */
type RoundLapse = {
  readonly from: string;
  readonly to: string | null;
  /** After the Round's last finished hold, so its speakers' audio is needed. */
  readonly mayHold: boolean;
};

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * What web's governance means for one Round (LAUNCH-8.1): every lapse since it
 * launched, oldest first, the last open while governance is run out by the
 * database's own clock now. Governance that ran out before the launch was never
 * this Round's (a deployment without media), and neither was a lapse that began
 * before it. A lapse a finished hold already spans needs no audio. Pure.
 */
export const roundLapsesOf = (
  read: GovernanceRead | null,
  round: { readonly launchedAtMs: number; readonly heldUntilMs: number },
): readonly RoundLapse[] => {
  if (read === null) return [];
  const spans = [
    ...read.lapses
      .filter((lapse) => lapse.fromMs > round.launchedAtMs)
      .slice()
      .sort((a, b) => a.fromMs - b.fromMs),
    ...(read.governedUntilMs > round.launchedAtMs &&
    read.governedUntilMs <= read.nowMs
      ? [{ fromMs: read.governedUntilMs, toMs: null }]
      : []),
  ];
  return spans.map((span) => ({
    from: iso(span.fromMs),
    to: span.toMs === null ? null : iso(span.toMs),
    mayHold: span.fromMs > round.heldUntilMs,
  }));
};

/**
 * Web's governance as a running Round reads it, under its lock. A step taken in
 * the same transaction runs at most this read's duration past a lapse that
 * begins after it; the next step holds the Round from the lapse instant.
 */
export async function readRoundControl(
  tx: Tx,
  round: {
    readonly id: string;
    readonly launchedAtMs: number;
    /** The end of the Round's last finished hold (`clock_stops`), if any. */
    readonly heldUntilMs: number;
  },
): Promise<RoundControl> {
  const [governance] = await query(
    tx,
    z.object({ now: postgresInstantMs, governed_until: postgresInstantMs }),
    sql`
      select clock_timestamp() as now, governed_until
      from media_floor_governance`,
  );
  const recorded = await query(
    tx,
    z.object({ lapsed_from: postgresInstantMs, lapsed_to: postgresInstantMs }),
    sql`
      select lapsed_from, lapsed_to from media_floor_lapses
      where lapsed_from > (select created_at from rounds where id = ${round.id})
      order by lapsed_from`,
  );
  const lapses: RoundControl['lapses'][number][] = [];
  for (const { mayHold, ...lapse } of roundLapsesOf(
    governance
      ? {
          nowMs: governance.now,
          governedUntilMs: governance.governed_until,
          lapses: recorded.map((row) => ({
            fromMs: row.lapsed_from,
            toMs: row.lapsed_to,
          })),
        }
      : null,
    round,
  ))
    lapses.push({
      ...lapse,
      confirmedUntil: mayHold
        ? await confirmedUntil(tx, round.id, lapse.from)
        : null,
    });
  return { lapses };
}
