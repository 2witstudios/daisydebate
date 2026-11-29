import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createLiveRounds } from './live-rounds';

setupRitewayBun();

test('measuring starts when N Rounds are live, and records whether N held', async () => {
  let clock = 1_000;
  const live = createLiveRounds({ n: 3, barrierMs: 60_000, now: () => clock });
  let released = false;
  void live.barrier().then(() => {
    released = true;
  });
  live.opened();
  live.opened();
  await Bun.sleep(0);
  assert({
    given: 'two of three Rounds live',
    should: 'hold the barrier',
    actual: { released, measuring: live.measuring() },
    expected: { released: false, measuring: false },
  });
  clock = 2_000;
  live.opened();
  await Bun.sleep(0);
  assert({
    given: 'the third Round live',
    should: 'release the barrier and start the window then',
    actual: { released, measuring: live.measuring() },
    expected: { released: true, measuring: true },
  });
  clock = 9_000;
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
  const live = createLiveRounds({ n: 2, barrierMs: 60_000, now: () => 0 });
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
  const live = createLiveRounds({ n: 50, barrierMs: 5, now: () => 0 });
  live.opened();
  await live.barrier();
  live.stop();
  assert({
    given: 'one of fifty Rounds live when the barrier deadline passes',
    should: 'measure anyway with the shortfall on record',
    actual: live.summary().live,
    expected: { max: 1, minWhileMeasuring: 1 },
  });
});

test('a run stopped before N were live releases its waiting Rounds', async () => {
  const live = createLiveRounds({ n: 2, barrierMs: 60_000, now: () => 0 });
  live.opened();
  const released = Promise.race([
    live.barrier().then(() => 'released'),
    Bun.sleep(50).then(() => 'still waiting'),
  ]);
  live.stop();
  assert({
    given: 'one of two Rounds at the barrier when the time limit stops the run',
    should: 'release it so it can settle, and measure nothing',
    actual: {
      released: await released,
      measuring: live.measuring(),
      summary: live.summary(),
    },
    expected: {
      released: 'released',
      measuring: false,
      summary: { live: { max: 1, minWhileMeasuring: null }, window: null },
    },
  });
});
