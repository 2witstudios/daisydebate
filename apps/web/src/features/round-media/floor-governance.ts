import type { Waits } from '@daisy/clock';
import { repeatEvery } from '@daisy/worker';
import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_GOVERNANCE_RENEW_MS,
} from '@daisy/protocol/floor-guard';

/**
 * Web's floor governance (LAUNCH-7.1, ADR 0943): while this process runs with
 * media, it pushes the one governance instant past the database clock each
 * second. Once no web process can, the media worker's floor guard closes
 * every open microphone. A renewal that fails is only reported: the next one
 * is a second away, and four may fail before governance lapses.
 */
export function startFloorGovernance(input: {
  readonly renew: (lapseMs: number) => Promise<unknown>;
  readonly waits: Waits;
  readonly failed: (error: unknown) => void;
}) {
  return repeatEvery({
    waits: input.waits,
    everyMs: FLOOR_GOVERNANCE_RENEW_MS,
    runOnStart: true,
    run: () => input.renew(FLOOR_GOVERNANCE_LAPSE_MS),
    failed: input.failed,
  });
}
