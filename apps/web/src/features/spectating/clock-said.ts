import { clockMilestone } from '../debate-room/clock';
import type { ObservedRound } from '../round-runtime/observed-round';

/**
 * What a spectator's screen reader hears of the Round's clock: a clock's
 * marks (a minute left, 30 seconds, time) naming it, and for the countdown,
 * once, the speech it leads to; never the countdown's own marks, which end
 * in nothing a spectator can wait for (ISSUE-1581). The words hold while the
 * countdown runs, so a polite region says them once.
 */
export function spectatorClockSaid(watched: ObservedRound): string | null {
  const clock = watched.clock;
  if (clock === null) return null;
  if (clock.kind !== 'countdown')
    return clockMilestone(clock.label, clock.remainingMs);
  const next = watched.speeches.find((speech) => speech.state === 'next');
  return next
    ? `${next.key} · ${next.label} is about to start.`
    : 'The next speech is about to start.';
}
