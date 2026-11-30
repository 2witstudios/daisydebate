import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createRoundMediaOperations } from './operations';
import type { MediaOperationInput } from './operation-context';
setupRitewayBun();

type FloorAnswer = Awaited<
  ReturnType<MediaOperationInput['store']['requestMediaFloor']>
>;
const operationsWith = (answer: FloorAnswer) => {
  const asked: unknown[] = [];
  const progress: string[] = [];
  const operations = createRoundMediaOperations({
    store: {
      requestMediaFloor: async (request: unknown) => {
        asked.push(request);
        return answer;
      },
      mediaReconcileProgress: async (sessionId: string) => {
        progress.push(sessionId);
        return { servedVersion: 9, unsafeAt: null, endedAt: null };
      },
    },
    reporter: { capture: () => undefined },
    nextId: () => 'id',
    now: () => 0,
    logger: { log: () => undefined },
    recoveryHeartbeatMs: 0,
    governs: () => true,
  } as unknown as MediaOperationInput);
  return { operations, asked, progress };
};

test('a moved floor asks for a floor pass and waits until one has served it', async () => {
  const requested = operationsWith({
    kind: 'requested',
    sessionId: 'session',
    version: 9,
    requestedAt: '2026-01-01T00:00:00.000Z',
  });
  assert({
    given: 'a commit that moved the floor of a Round with media',
    should: "request the floor and wait on that session's pass",
    actual: [
      (await requested.operations.floorMoved('round')).kind,
      requested.asked,
      requested.progress,
    ],
    expected: ['requested', [{ roundId: 'round' }], ['session']],
  });
  const early = operationsWith({ kind: 'early', inMs: 40 });
  assert({
    given: 'an instant the database clock has not reached yet',
    should: 'say how long is left and start no pass',
    actual: [
      await early.operations.floorMoved('round', '2026-01-01T00:00:01.000Z'),
      early.asked,
      early.progress,
    ],
    expected: [
      { kind: 'early', inMs: 40 },
      [{ roundId: 'round', at: '2026-01-01T00:00:01.000Z' }],
      [],
    ],
  });
  const none = operationsWith({ kind: 'none' });
  assert({
    given: 'a Round with no media session',
    should: 'do nothing more',
    actual: [(await none.operations.floorMoved('round')).kind, none.progress],
    expected: ['none', []],
  });
});

test('the tick asks for the floor where it moved, and reconciles plainly elsewhere, a failed pass included', async () => {
  const now = '2026-01-01T00:00:10.000Z';
  const session = (
    roundId: string,
    changes: { roundChangedAt?: string; lastPassClean?: boolean },
  ) => ({
    roundId,
    now,
    lastPassAt: '2026-01-01T00:00:05.000Z',
    roundChangedAt: '2026-01-01T00:00:00.000Z',
    roundStatus: 'in_progress',
    sourceVoided: false,
    finalSegmentEndedAt: null,
    postRoundCall: {
      optedIn: false,
      status: 'in_progress',
      sessionOpen: true,
      roundEndedAt: null,
      openedAt: null,
      vacantSince: null,
    },
    unsafe: false,
    lastPassClean: true,
    claimWait: null,
    clock: {
      startedAt: null,
      countdownMs: 0,
      segmentTotal: 1,
      prepBudgetMs: null,
      activePrep: null,
      stops: [],
      prepEndedAt: null,
      interjection: null,
      startGateAt: null,
      hold: null,
      segmentCount: 0,
      lastSegment: null,
    },
    ...changes,
  });
  const floors: string[] = [];
  const plain: string[] = [];
  const operations = createRoundMediaOperations({
    store: {
      activeMediaSessions: async () => [
        session('moved', { roundChangedAt: '2026-01-01T00:00:06.000Z' }),
        session('failed', { lastPassClean: false }),
        session('quiet', {}),
      ],
      requestMediaFloor: async ({ roundId }: { roundId: string }) => {
        floors.push(roundId);
        return { kind: 'none' };
      },
      requestMediaReconcile: async ({ roundId }: { roundId: string }) => {
        plain.push(roundId);
        throw Error('settled');
      },
    },
    reporter: { capture: () => undefined },
    nextId: () => 'id',
    now: () => 0,
    logger: { log: () => undefined },
    recoveryHeartbeatMs: 2_000,
    governs: () => true,
  } as unknown as MediaOperationInput);
  await operations.recoverActiveSessions();
  assert({
    given: 'a Round whose floor moved, one whose last pass failed, one quiet',
    should:
      'ask for the floor for the first only; a failed pass’s finish already left its floor unserved',
    actual: [floors, plain.sort()],
    expected: [['moved'], ['failed', 'quiet']],
  });
});
