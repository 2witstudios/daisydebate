import type { Waits } from '@daisy/clock';
import { repeatEvery } from '@daisy/worker';
import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_GOVERNANCE_RENEW_MS,
  FLOOR_OPEN_MARGIN_MS,
} from '@daisy/protocol/floor-guard';

/**
 * Web's floor governance as this process holds it (LAUNCH-7.1, ADR 0943).
 * The database instant is what the media worker's floor guard reads; this is
 * the same promise on this process's own clock, counted from before each
 * renewal was sent, so it ends no later than the database's. While it does
 * not hold, this process opens no publishing: a guard closing a floor web
 * cannot vouch for never meets web reopening it.
 */
export function createFloorGovernance(input: {
  readonly waits: Waits;
  readonly renew: (lapseMs: number) => Promise<unknown>;
}) {
  let governsUntilMs = Number.NEGATIVE_INFINITY;
  return {
    /** One renewal; only a renewal that succeeded extends governance. */
    async renew() {
      const sentAtMs = input.waits.nowMs();
      await input.renew(FLOOR_GOVERNANCE_LAPSE_MS);
      governsUntilMs = Math.max(
        governsUntilMs,
        sentAtMs + FLOOR_GOVERNANCE_LAPSE_MS,
      );
    },
    /**
     * Whether this process may open publishing: its own last renewal governs
     * for at least one more write deadline, so an open sent now lands before
     * the guard could see a lapse.
     */
    governs: () => governsUntilMs - input.waits.nowMs() > FLOOR_OPEN_MARGIN_MS,
    /** How much longer it governs, zero once it does not. */
    governedForMs: () =>
      Math.min(
        FLOOR_GOVERNANCE_LAPSE_MS,
        Math.max(0, Math.floor(governsUntilMs - input.waits.nowMs())),
      ),
  };
}
export type FloorGovernance = ReturnType<typeof createFloorGovernance>;

/**
 * Renews governance each second while this process runs with media. A
 * renewal that fails is only reported: the next one is a second away, and
 * four may fail before governance lapses.
 */
export function startFloorGovernance(input: {
  readonly governance: Pick<FloorGovernance, 'renew'>;
  readonly waits: Waits;
  readonly failed: (error: unknown) => void;
}) {
  return repeatEvery({
    waits: input.waits,
    everyMs: FLOOR_GOVERNANCE_RENEW_MS,
    runOnStart: true,
    run: () => input.governance.renew(),
    failed: input.failed,
  });
}
