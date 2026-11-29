import { createInvariantError } from '@daisy/errors';
import type { RoundRules } from '@daisy/protocol/format';
import type { PlatformIncidentCause } from '@daisy/protocol/round';
import { debateInvariantIds } from './invariant-ids';
import type { ClockSegment, ClockState } from './round-clock-state';
import { clearInterjectionAt } from './round-interjection';

type ClockIncidentChange =
  | {
      readonly kind: 'opened';
      readonly since: string;
      readonly cause: PlatformIncidentCause;
      readonly resumePoint: string | null;
    }
  | {
      readonly kind: 'resumed';
      readonly at: string;
      readonly returnedMs: number;
    }
  | { readonly kind: 'ended'; readonly at: string };

export type ClockChange =
  | { readonly kind: 'open'; readonly row: ClockSegment }
  | {
      readonly kind: 'close';
      readonly sequence: number;
      readonly key: string;
      readonly atMs: number;
    }
  /** A platform incident silenced the open speech at this confirmed instant. */
  | { readonly kind: 'stop'; readonly sequence: number; readonly atMs: number }
  /** The speech runs again here, owed this total of returned airtime. */
  | {
      readonly kind: 'resume';
      readonly sequence: number;
      readonly atMs: number;
      readonly returnedMs: number;
    }
  /**
   * The open speech's returned airtime is now this total: a stopping
   * interjection reserved its maximum, or settled to the time it really
   * stopped (INTJ-5). The row's due instant moves; nobody's microphone does.
   */
  | {
      readonly kind: 'returned';
      readonly sequence: number;
      readonly returnedMs: number;
    }
  /**
   * Who speaks for the record in the open segment changed at this instant: a
   * point of information was granted or gave the speech back, or a seat
   * left. The segment and its clock run on.
   */
  | {
      readonly kind: 'speakers';
      readonly sequence: number;
      readonly atMs: number;
      /** The debater giving a granted point of information, if any. */
      readonly poiHolder: string | null;
      /** The seats that have left from this instant, when a leave changed them. */
      readonly absent?: readonly string[];
    }
  /** What this transition did to a platform incident, for its durable row. */
  | { readonly kind: 'incident'; readonly change: ClockIncidentChange };
export type ClockTransition = {
  readonly state: ClockState;
  readonly changes: readonly ClockChange[];
};

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * A segment's close, the one shared primitive for clock and commands; sequence
 * is calculation identity. Closing ends the segment's interjection and every
 * request in it, and starts at this exact instant any prep the next
 * segment's side called while it ran (INTX-2).
 */
export const closeClockSegment = (
  initial: ClockState,
  rules: RoundRules,
  sequence: number,
  atMs: number,
): ClockTransition => {
  const open = initial.rows.find(
    (row) => row.sequence === sequence && row.endedAtMs === null,
  );
  if (!open)
    throw createInvariantError(
      debateInvariantIds.liveOpenSegmentCount,
      'No open segment remains to close',
    );
  const cleared = clearInterjectionAt(initial, rules, atMs);
  const state = cleared.state;
  const { prep } = state.checkpoint;
  return {
    state: {
      ...state,
      rows: state.rows.map((one) =>
        one.sequence === sequence ? { ...one, endedAtMs: atMs } : one,
      ),
      checkpoint: {
        ...state.checkpoint,
        prep:
          prep.phase === 'called'
            ? { phase: 'running', side: prep.side, started_at: iso(atMs) }
            : prep,
      },
    },
    changes: [
      ...cleared.changes,
      { kind: 'close', sequence, key: open.key, atMs },
    ],
  };
};
