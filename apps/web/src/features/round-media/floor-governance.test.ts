import { assert, setupRitewayBun, test } from 'riteway/bun';
import { virtualClock } from '@daisy/clock/testing';
import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_OPEN_MARGIN_MS,
} from '@daisy/protocol/floor-guard';
import { createFloorGovernance } from './floor-governance';
setupRitewayBun();

test('web governs from its own renewals, and opens only with a write deadline to spare', async () => {
  const waits = virtualClock(0);
  let fails = false;
  const governance = createFloorGovernance({
    waits,
    renew: async () => {
      if (fails) throw new Error('database');
    },
  });
  const before = [governance.governs(), governance.governedForMs()];
  await governance.renew();
  const renewed = [governance.governs(), governance.governedForMs()];
  await waits.advance(FLOOR_GOVERNANCE_LAPSE_MS - FLOOR_OPEN_MARGIN_MS);
  const short = [governance.governs(), governance.governedForMs()];
  fails = true;
  await governance.renew().catch(() => undefined);
  await waits.advance(FLOOR_OPEN_MARGIN_MS);
  assert({
    given:
      'no renewal, one renewal, a renewal running short, then a failed renewal and the lapse',
    should:
      'open nothing until renewed, stop opening with one write deadline left, never extend on a failure, and vouch zero once lapsed',
    actual: [
      before,
      renewed,
      short,
      [governance.governs(), governance.governedForMs()],
    ],
    expected: [
      [false, 0],
      [true, FLOOR_GOVERNANCE_LAPSE_MS],
      [false, FLOOR_OPEN_MARGIN_MS],
      [false, 0],
    ],
  });
});
