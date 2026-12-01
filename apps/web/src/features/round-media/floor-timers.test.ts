import { assert, setupRitewayBun, test } from 'riteway/bun';
import { manualWaits } from '../../lib/manual-waits.test-support';
import { createFloorTimers, floorInstants } from './floor-timers';
import type { RecoverySession } from './recovery-due';
setupRitewayBun();

const at = (ms: number) => new Date(ms).toISOString();
const speaking = (roundId: string, endsAtMs: number) =>
  ({
    roundId,
    now: at(10_000),
    clock: {
      startedAt: at(0),
      countdownMs: 0,
      segmentTotal: 2,
      prepBudgetMs: null,
      activePrep: null,
      stops: [],
      prepEndedAt: null,
      interjection: null,
      startGateAt: null,
      hold: null,
      segmentCount: 1,
      lastSegment: {
        startedAt: at(0),
        endedAt: null,
        durationMs: endsAtMs,
        returnedMs: 0,
      },
    },
  }) as unknown as RecoverySession;

test("each live Round's next floor instant, as long from now as the database clock says", () => {
  assert({
    given:
      'two speeches ending 5 s and 20 s after the read, and a read that took 30 ms',
    should: 'time each from the database clock, less the read',
    actual: floorInstants([speaking('a', 15_000), speaking('b', 30_000)], 30),
    expected: [
      { roundId: 'a', at: at(15_000), inMs: 4_970 },
      { roundId: 'b', at: at(30_000), inMs: 19_970 },
    ],
  });
  assert({
    given: 'a Round held with nothing ahead',
    should: 'arm nothing for it',
    actual: floorInstants(
      [
        {
          ...speaking('held', 15_000),
          clock: {
            ...speaking('held', 15_000).clock,
            hold: { resumesAt: null },
          },
        },
      ],
      0,
    ),
    expected: [],
  });
});

test('a timer fires its Round at the instant, re-arms when the database says early, and one read replaces the last', async () => {
  const { tasks, waits, armed } = manualWaits();
  const fired: [string, string][] = [];
  let answer: { kind: 'early'; inMs: number } | { kind: 'requested' } = {
    kind: 'early',
    inMs: 3,
  };
  const timers = createFloorTimers({
    waits,
    fire: async (roundId, instant) => {
      fired.push([roundId, instant]);
      return answer;
    },
    failed: () => undefined,
  });
  timers.follow([
    { roundId: 'a', at: at(15_000), inMs: 5_000 },
    { roundId: 'b', at: at(30_000), inMs: 20_000 },
  ]);
  timers.follow([
    { roundId: 'a', at: at(15_000), inMs: 4_500 },
    { roundId: 'c', at: at(40_000), inMs: 30_000 },
  ]);
  assert({
    given: 'a second read that keeps one instant, drops one and adds one',
    should: 'keep the kept timer, cancel the dropped one and arm the new one',
    actual: [
      armed,
      tasks.has(5_000),
      tasks.has(20_000),
      tasks.has(30_000),
      tasks.size,
    ],
    expected: [[5_000, 20_000, 30_000], true, false, true, 2],
  });
  await tasks.get(5_000)!();
  answer = { kind: 'requested' };
  await tasks.get(3)!();
  assert({
    given: 'a timer the database found 3 ms early, and then on time',
    should: 'fire its Round, re-arm for the rest, and fire once more',
    actual: fired,
    expected: [
      ['a', at(15_000)],
      ['a', at(15_000)],
    ],
  });
  timers.stop();
  assert({
    given: 'the worker stopped',
    should: 'leave no timer armed',
    actual: tasks.size,
    expected: 0,
  });
});

test('a stopped set of timers arms nothing, even for a read that lands after', () => {
  const { tasks, waits } = manualWaits();
  const timers = createFloorTimers({
    waits,
    fire: async () => ({ kind: 'requested' }),
    failed: () => undefined,
  });
  timers.stop();
  timers.follow([{ roundId: 'a', at: at(15_000), inMs: 5_000 }]);
  assert({
    given: 'a read listed after the worker stopped',
    should: 'arm no timer',
    actual: tasks.size,
    expected: 0,
  });
});

test('an early answer re-arms only while the latest read still wants that instant', async () => {
  const { tasks, waits } = manualWaits();
  const fired = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<{ kind: 'early'; inMs: number }>();
  const timers = createFloorTimers({
    waits,
    fire: () => {
      fired.resolve();
      return answered.promise;
    },
    failed: () => undefined,
  });
  timers.follow([{ roundId: 'a', at: at(15_000), inMs: 5_000 }]);
  const firing = tasks.get(5_000)!();
  await fired.promise;
  // The Round's floor moved while the database answered: the next read wants another instant.
  timers.follow([{ roundId: 'a', at: at(16_000), inMs: 900 }]);
  answered.resolve({ kind: 'early', inMs: 3 });
  await firing;
  assert({
    given:
      'an instant the next read replaced while its request was answered early',
    should: 'keep the new timer and not re-arm the replaced one',
    actual: [tasks.has(900), tasks.has(3), tasks.size],
    expected: [true, false, 1],
  });
  timers.stop();
});

test('stopping waits for a pass a fired timer already started', async () => {
  const { tasks, waits } = manualWaits();
  const pass = Promise.withResolvers<{ kind: 'requested' }>();
  const timers = createFloorTimers({
    waits,
    fire: () => pass.promise,
    failed: () => undefined,
  });
  timers.follow([{ roundId: 'a', at: at(15_000), inMs: 5_000 }]);
  void tasks.get(5_000)!();
  await Promise.resolve();
  let stopped = false;
  const stopping = timers.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  const whilePassing = stopped;
  pass.resolve({ kind: 'requested' });
  await stopping;
  assert({
    given: 'a stop while a fired timer’s pass is still running',
    should: 'resolve only once that pass has ended',
    actual: [whilePassing, stopped],
    expected: [false, true],
  });
});

test('an early answer for a Round the next read dropped re-arms nothing', async () => {
  const { tasks, waits } = manualWaits();
  const fired = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<{ kind: 'early'; inMs: number }>();
  const timers = createFloorTimers({
    waits,
    fire: () => {
      fired.resolve();
      return answered.promise;
    },
    failed: () => undefined,
  });
  timers.follow([{ roundId: 'a', at: at(15_000), inMs: 5_000 }]);
  const firing = tasks.get(5_000)!();
  await fired.promise;
  // The Round's session ended while the database answered: the next read lists nothing.
  timers.follow([]);
  answered.resolve({ kind: 'early', inMs: 3 });
  await firing;
  assert({
    given:
      'an instant answered early for a Round the next read no longer lists',
    should: 'arm no timer for it',
    actual: [tasks.has(3), tasks.size],
    expected: [false, 0],
  });
});
