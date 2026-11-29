import { assert, setupRitewayBun, test } from 'riteway/bun';
import { manualWaits } from '../../lib/manual-waits.test-support';
import { startRoundMediaRecovery } from './recovery-worker';
setupRitewayBun();

test('a pass waits only for the session list, so a slow Round holds only itself', async () => {
  const gate = Promise.withResolvers<void>();
  const { tasks, waits, armed } = manualWaits();
  let calls = 0;
  let closed = false;
  const service = startRoundMediaRecovery({
    recover: async (listed) => {
      calls++;
      listed(['round']);
      await gate.promise;
    },
    failed: () => {
      throw Error('unexpected');
    },
    waits,
  });
  await service.started;
  await tasks.get(500)!();
  const stopping = service.stop().then(() => {
    closed = true;
  });
  await Promise.resolve();
  assert({
    given: 'recovery still in flight with a live session',
    should:
      'start the next pass at 500 ms anyway, and stop only after every pass',
    actual: [calls, armed, closed],
    expected: [2, [500, 500], false],
  });
  gate.resolve();
  await stopping;
  assert({
    given: 'shutdown awaited the recovery work',
    should: 'arm nothing more',
    actual: [calls, tasks.size, closed],
    expected: [2, 0, true],
  });
});

test('no live media session backs recovery off', async () => {
  const { tasks, waits, armed } = manualWaits();
  const service = startRoundMediaRecovery({
    recover: async (listed) => listed([]),
    failed: () => {
      throw Error('unexpected');
    },
    waits,
  });
  await service.started;
  await tasks.get(500)!();
  await tasks.get(1000)!();
  await service.stop();
  assert({
    given: 'three passes that list no session',
    should: 'wait longer before each next pass',
    actual: armed,
    expected: [500, 1000, 2000],
  });
});

test('a failed list is reported and backs off', async () => {
  const { tasks, waits, armed } = manualWaits();
  const failures: unknown[] = [];
  const outage = new Error('list failed');
  const service = startRoundMediaRecovery({
    recover: async () => {
      throw outage;
    },
    failed: (error) => failures.push(error),
    waits,
  });
  await service.started;
  await tasks.get(500)!();
  await service.stop();
  assert({
    given: 'two passes whose list fails',
    should: 'report each and grow the wait',
    actual: { failures, armed },
    expected: { failures: [outage, outage], armed: [500, 1000] },
  });
});

test("the probe's live Round alone is no work for media recovery", async () => {
  const { tasks, waits, armed } = manualWaits();
  const service = startRoundMediaRecovery({
    recover: async (listed) => listed(['probe']),
    probeRoundId: 'probe',
    failed: () => {
      throw Error('unexpected');
    },
    waits,
  });
  await service.started;
  await tasks.get(500)!();
  await service.stop();
  assert({
    given: 'only the availability probe Round with a live media session',
    should: 'back off as idle',
    actual: armed,
    expected: [500, 1000],
  });
});

test("the session list arms each live Round's floor instant, never the probe's", async () => {
  const { tasks, waits } = manualWaits();
  const asked: [string, string][] = [];
  const service = startRoundMediaRecovery({
    recover: async (listed) => {
      listed(
        ['round', 'probe'],
        [
          { roundId: 'round', at: '2026-01-01T00:00:01.234Z', inMs: 1_234 },
          { roundId: 'probe', at: '2026-01-01T00:00:00.777Z', inMs: 777 },
        ],
      );
    },
    floorAt: async (roundId, at) => {
      asked.push([roundId, at]);
      return { kind: 'requested' };
    },
    probeRoundId: 'probe',
    failed: () => {
      throw Error('unexpected');
    },
    waits,
  });
  await service.started;
  await tasks.get(1_234)!();
  assert({
    given: "a list naming a Round's instant 1234 ms ahead, and the probe's",
    should: 'ask for that Round at its instant and arm nothing for the probe',
    actual: [asked, tasks.has(777)],
    expected: [[['round', '2026-01-01T00:00:01.234Z']], false],
  });
  await service.stop();
});
