import { assert, setupRitewayBun, test } from 'riteway/bun';
import { virtualClock } from '@daisy/clock/testing';
import { createLiveRounds } from './live-rounds';

setupRitewayBun();

const setup = (n: number, barrierMs = 60_000) => {
  const clock = virtualClock(1_000);
  const live = createLiveRounds({
    n,
    barrierMs,
    now: clock.nowMs,
    waits: clock,
  });
  let released = false;
  void live.barrier().then(() => {
    released = true;
  });
  return { clock, live, released: () => released };
};

test('measuring starts when N Rounds are live, and records whether N held', async () => {
  const { clock, live, released } = setup(3);
  live.opened();
  live.opened();
  await clock.settle();
  assert({
    given: 'two of three Rounds live',
    should: 'hold the barrier',
    actual: { released: released(), measuring: live.measuring() },
    expected: { released: false, measuring: false },
  });
  await clock.advance(1_000);
  live.opened();
  await clock.settle();
  assert({
    given: 'the third Round live',
    should: 'release the barrier and start the window then',
    actual: {
      released: released(),
      measuring: live.measuring(),
      current: live.current(),
    },
    expected: { released: true, measuring: true, current: 3 },
  });
  await clock.advance(7_000);
  live.stop();
  live.closed();
  assert({
    given: 'N held until the stop, then a Round drained',
    should: 'report N for the whole window; the drain is outside it',
    actual: live.summary(),
    expected: {
      live: { max: 3, minWhileMeasuring: 3 },
      window: { fromMs: 2_000, toMs: 9_000 },
    },
  });
});

test('a Round that leaves play while measuring breaks N', () => {
  const { live } = setup(2);
  live.opened();
  live.opened();
  live.closed();
  live.opened();
  live.stop();
  assert({
    given: 'one of two Rounds ending and another starting mid-window',
    should: 'record the dip below N',
    actual: live.summary().live,
    expected: { max: 2, minWhileMeasuring: 1 },
  });
});

test('a cell that never reaches N measures at the deadline, and says so', async () => {
  const { clock, live, released } = setup(50, 5_000);
  live.opened();
  await clock.advance(4_999);
  const early = released();
  await clock.advance(1);
  live.stop();
  assert({
    given: 'one of fifty Rounds live when the barrier deadline passes',
    should:
      'hold until the deadline, then measure with the shortfall on record',
    actual: { early, late: released(), live: live.summary().live },
    expected: {
      early: false,
      late: true,
      live: { max: 1, minWhileMeasuring: 1 },
    },
  });
});

test('a run stopped before N were live releases its waiting Rounds', async () => {
  const { clock, live, released } = setup(2);
  live.opened();
  live.stop();
  await clock.settle();
  assert({
    given: 'one of two Rounds at the barrier when the time limit stops the run',
    should: 'release it so it can settle, and measure nothing',
    actual: {
      released: released(),
      measuring: live.measuring(),
      sleepers: clock.sleepers(),
      summary: live.summary(),
    },
    expected: {
      released: true,
      measuring: false,
      sleepers: 0,
      summary: { live: { max: 1, minWhileMeasuring: null }, window: null },
    },
  });
});
