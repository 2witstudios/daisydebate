import { instantMs, type Waits } from '@daisy/clock';
import { nextFloorInstant } from '@daisy/debate-engine/floor-instants';
import type { RecoverySession } from './recovery-due';

/** When one Round's floor next moves, and how long from now by the database clock. */
export type FloorInstant = {
  readonly roundId: string;
  readonly at: string;
  readonly inMs: number;
};

/**
 * Each listed Round's next floor instant (FAST-3), timed from the database
 * clock the tick read, less how long that read took to come back. That can
 * only make a timer early, never late, and an early one stamps nothing.
 */
export const floorInstants = (
  sessions: readonly Pick<RecoverySession, 'roundId' | 'now' | 'clock'>[],
  readMs: number,
): readonly FloorInstant[] =>
  sessions.flatMap((session) => {
    const nowMs = instantMs(session.now);
    const next = nextFloorInstant(session.clock, nowMs);
    return next === null
      ? []
      : [
          {
            roundId: session.roundId,
            at: new Date(next).toISOString(),
            inMs: Math.max(0, next - nowMs - readMs),
          },
        ];
  });

type Timer = { readonly at: string; readonly stop: AbortController };

/**
 * One timer per live Round, at its next floor instant, on injected time (ADR
 * 0915). Each read replaces the set: a kept instant keeps its timer, a moved
 * or dropped one is cancelled. A timer asks for the floor at its instant; the
 * database clock decides whether that is early, and an early answer re-arms for
 * what is left. The 500 ms tick stays the backstop for a timer that is lost.
 */
export function createFloorTimers(input: {
  readonly waits: Waits;
  readonly fire: (
    roundId: string,
    at: string,
  ) => Promise<{ readonly kind: string; readonly inMs?: number }>;
  readonly failed: (error: unknown) => void;
}) {
  const timers = new Map<string, Timer>();
  /** The instant the latest read wants for each Round; a re-arm must match it. */
  let wanted = new Map<string, string>();
  /** Stopped for good: a read or an answer arriving after arms nothing. */
  let stopped = false;
  /** Passes a fired timer started, which a stop waits for. */
  const firing = new Set<Promise<void>>();
  const arm = ({ roundId, at, inMs }: FloorInstant) => {
    if (stopped) return;
    const timer: Timer = { at, stop: new AbortController() };
    timers.set(roundId, timer);
    const fired: Promise<void> = input.waits
      .sleep(inMs, timer.stop.signal)
      .then(async () => {
        if (timer.stop.signal.aborted) return;
        timers.delete(roundId);
        try {
          const answer = await input.fire(roundId, at);
          // Re-armed only while the latest read still wants this very instant.
          if (
            answer.kind === 'early' &&
            answer.inMs !== undefined &&
            wanted.get(roundId) === at &&
            !timers.has(roundId)
          )
            arm({ roundId, at, inMs: answer.inMs });
        } catch (error) {
          input.failed(error);
        }
      })
      .finally(() => firing.delete(fired));
    firing.add(fired);
  };
  const cancel = (roundId: string) => {
    timers.get(roundId)?.stop.abort();
    timers.delete(roundId);
  };
  return {
    follow(instants: readonly FloorInstant[]) {
      if (stopped) return;
      wanted = new Map(instants.map(({ roundId, at }) => [roundId, at]));
      for (const [roundId, timer] of timers)
        if (wanted.get(roundId) !== timer.at) cancel(roundId);
      for (const instant of instants)
        if (!timers.has(instant.roundId)) arm(instant);
    },
    /** Cancels every timer and resolves once the passes already fired have ended. */
    async stop() {
      stopped = true;
      for (const roundId of [...timers.keys()]) cancel(roundId);
      await Promise.all(firing);
    },
  };
}
