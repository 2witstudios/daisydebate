import { assert, setupRitewayBun, test } from 'riteway/bun';
import { CAPTURE_FINISHED_EXIT, createCaptureSupervisor } from './supervisor';
setupRitewayBun();

type Scope = { roundId: string; sessionId: string; workerId: string };
const harness = (maxSessions = 2) => {
  let now = 0,
    ids = 0,
    offered: { roundId: string; sessionId: string }[] = [],
    seenExcluded: readonly string[] = [];
  const launched: Scope[] = [],
    stopped: string[] = [],
    limits: number[] = [],
    exits = new Map<string, (code: number) => void>();
  const supervisor = createCaptureSupervisor({
    maxSessions,
    retryMs: { initial: 1000, max: 4000 },
    heldMs: 30000,
    nowMs: () => now,
    nextWorkerId: () => `worker${++ids}`,
    discover: async (limit, excluded) => {
      limits.push(limit);
      seenExcluded = excluded;
      return offered
        .filter((s) => !excluded.includes(s.sessionId))
        .slice(0, limit);
    },
    launch: (scope) => {
      launched.push(scope);
      return {
        exited: new Promise<number>((resolve) =>
          exits.set(scope.workerId, resolve),
        ),
        stop: () => {
          stopped.push(scope.workerId);
          exits.get(scope.workerId)?.(0);
        },
      };
    },
    failed: () => {},
  });
  return {
    supervisor,
    launched,
    stopped,
    limits,
    excluded: () => seenExcluded,
    offer: (...sessions: string[]) => {
      offered = sessions.map((s) => ({ roundId: `round${s}`, sessionId: s }));
    },
    exit: async (workerId: string, code: number) => {
      exits.get(workerId)?.(code);
      await Bun.sleep(0);
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
};

test('each discovered session gets one capture process up to capacity', async () => {
  const h = harness(2);
  h.offer('a', 'b', 'c');
  await h.supervisor.tick();
  await h.supervisor.tick();
  assert({
    given: 'three sessions needing capture and a capacity of two',
    should:
      'launch one process per session with a fresh worker id, never twice',
    actual: { launched: h.launched, limits: h.limits },
    expected: {
      launched: [
        { roundId: 'rounda', sessionId: 'a', workerId: 'worker1' },
        { roundId: 'roundb', sessionId: 'b', workerId: 'worker2' },
      ],
      limits: [2],
    },
  });
});

test('a session whose process ends is rediscovered and taken over by a new worker', async () => {
  const h = harness(2);
  h.offer('a');
  await h.supervisor.tick();
  await h.exit('worker1', 0);
  await h.supervisor.tick();
  assert({
    given: 'a capture process that exits while its session still needs capture',
    should:
      'relaunch under a fresh worker id so the lease is taken over at a new epoch',
    actual: h.launched.map((s) => s.workerId),
    expected: ['worker1', 'worker2'],
  });
});

test('a failing session backs off exponentially without blocking others', async () => {
  const h = harness(2);
  h.offer('a');
  await h.supervisor.tick();
  await h.exit('worker1', 1);
  await h.supervisor.tick();
  h.advance(999);
  await h.supervisor.tick();
  h.advance(1);
  await h.supervisor.tick();
  await h.exit('worker2', 1);
  h.advance(1999);
  h.offer('a', 'b');
  await h.supervisor.tick();
  h.advance(1);
  await h.supervisor.tick();
  assert({
    given: 'repeated failures for one session and a second healthy session',
    should:
      'retry after 1 s then 2 s while launching the healthy session at once',
    actual: h.launched.map((s) => `${s.sessionId}:${s.workerId}`),
    expected: ['a:worker1', 'a:worker2', 'b:worker3', 'a:worker4'],
  });
});

test('stopping drains every capture process and launches nothing more', async () => {
  const h = harness(2);
  h.offer('a', 'b');
  await h.supervisor.tick();
  await h.supervisor.stop();
  h.offer('c');
  await h.supervisor.tick();
  assert({
    given: 'two running capture processes and a stop',
    should: 'stop both, await their exit and refuse later launches',
    actual: { stopped: h.stopped, launched: h.launched.length },
    expected: { stopped: ['worker1', 'worker2'], launched: 2 },
  });
});

test('a running session rediscovered before its lease lands is not launched twice', async () => {
  const h = harness(3);
  h.offer('a');
  await h.supervisor.tick();
  await h.supervisor.tick();
  assert({
    given:
      'a session still offered while its process has not claimed the lease',
    should: 'keep exactly one capture process for it',
    actual: h.launched.map((s) => s.workerId),
    expected: ['worker1'],
  });
});

test("a terminal Round's capture process stops for good and is never relaunched", async () => {
  const failures: number[] = [];
  let launches = 0;
  const offered = [{ roundId: 'rounda', sessionId: 'a' }];
  const exits: ((code: number) => void)[] = [];
  const supervisor = createCaptureSupervisor({
    maxSessions: 2,
    retryMs: { initial: 1000, max: 4000 },
    heldMs: 30000,
    nowMs: () => 0,
    nextWorkerId: () => `worker${launches}`,
    discover: async () => offered,
    launch: () => {
      launches++;
      return {
        exited: new Promise<number>((resolve) => exits.push(resolve)),
        stop: () => undefined,
      };
    },
    failed: (status) => failures.push(status),
  });
  await supervisor.tick();
  exits[0]!(CAPTURE_FINISHED_EXIT);
  await Bun.sleep(0);
  // Discovery still offers the session (its Round is not yet completed).
  await supervisor.tick();
  await supervisor.tick();
  assert({
    given:
      'a capture process that exits because its session is definitely closed, then rediscovered',
    should:
      'never relaunch it and record no capture failure (ISSUE-494, ISSUE-495)',
    actual: { launches, failures },
    expected: { launches: 1, failures: [] },
  });
});

test('ISSUE-818 ISSUE-830: finished sessions never consume the discovery limit', async () => {
  const h = harness(1);
  h.offer('a', 'b');
  await h.supervisor.tick();
  await h.exit(h.launched[0]!.workerId, CAPTURE_FINISHED_EXIT);
  await h.supervisor.tick();
  assert({
    given:
      'a finished session still matched by discovery, ahead of a newer one',
    should: 'exclude it from the query, so one slot finds the newer session',
    actual: {
      excluded: h.excluded(),
      launched: h.launched.map((scope) => scope.sessionId),
      lastLimit: h.limits.at(-1),
    },
    expected: { excluded: ['a'], launched: ['a', 'b'], lastLimit: 1 },
  });
});

test('a session already running never uses up the discovery page', async () => {
  const h = harness(2);
  h.offer('a', 'b');
  await h.supervisor.tick();
  await h.exit(h.launched[0]!.workerId, CAPTURE_FINISHED_EXIT);
  h.offer('b', 'c');
  await h.supervisor.tick();
  assert({
    given: 'a running session whose lease is not held yet and one free slot',
    should: 'exclude it, so the free slot finds the new session',
    actual: {
      excludes: h.excluded().includes('b'),
      launched: h.launched.map((scope) => scope.sessionId),
    },
    expected: { excludes: true, launched: ['a', 'b', 'c'] },
  });
});

test('a capture that held for a while starts the pace again when it fails', async () => {
  const h = harness();
  h.offer('a');
  await h.supervisor.tick();
  await h.exit('worker1', 8);
  h.advance(1000);
  await h.supervisor.tick();
  await h.exit('worker2', 8);
  h.advance(2000);
  await h.supervisor.tick();
  h.advance(30000);
  await h.exit('worker3', 8);
  h.advance(999);
  await h.supervisor.tick();
  const before = h.launched.length;
  h.advance(1);
  await h.supervisor.tick();
  assert({
    given: 'a third process that held for 30 s, after two quick failures',
    should: 'wait the first step of the pace, not the third',
    actual: [before, h.launched.length],
    expected: [3, 4],
  });
});

test('a discovery pass says whether it launched, so its loop keeps pace only while it does (ISSUE-1590)', async () => {
  const h = harness(2);
  const empty = await h.supervisor.tick();
  h.offer('a');
  const found = await h.supervisor.tick();
  const again = await h.supervisor.tick();
  assert({
    given: 'nothing to capture, then a new session, then the same one running',
    should: 'report idle, worked, then idle',
    actual: [empty, found, again],
    expected: ['idle', 'worked', 'idle'],
  });
});
