import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { clockMilestone, clockUrgency } from './clock';

setupRitewayBun();

describe('clockUrgency', () => {
  test('thresholds', () => {
    assert({
      given: 'more than a minute left',
      should: 'be normal',
      actual: clockUrgency(60_001),
      expected: 'normal',
    });
    assert({
      given: 'exactly a minute left',
      should: 'be low',
      actual: clockUrgency(60_000),
      expected: 'low',
    });
    assert({
      given: 'fifteen seconds left',
      should: 'be critical',
      actual: clockUrgency(15_000),
      expected: 'critical',
    });
    assert({
      given: 'no time left',
      should: 'be over',
      actual: clockUrgency(0),
      expected: 'over',
    });
  });
});

describe('clockMilestone', () => {
  test('the marks a screen reader hears', () => {
    assert({
      given: 'two minutes, one minute, 30 seconds, 10 seconds and zero',
      should:
        'stay silent until a minute, then name the clock and each mark once crossed',
      actual: [120_000, 60_000, 30_000, 10_000, 0].map((ms) =>
        clockMilestone('Your prep', ms),
      ),
      expected: [
        null,
        'Your prep: 1 minute left',
        'Your prep: 30 seconds left',
        'Your prep: 30 seconds left',
        'Your prep: time',
      ],
    });
  });
});
