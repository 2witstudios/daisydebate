import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { emptyRuntimeCheckpointFor } from '@daisy/protocol/round';
import { rules } from '../round-media/media-world-seats.test-support';
import { credentialHash } from './stage-access';
import { createStageRoute } from './stage-route';

setupRitewayBun();

const secret = 'stage-secret';
type Deps = Parameters<typeof createStageRoute>[0];
const route = (
  over: object = {},
  revokedAt: Date | null = null,
  round: object = {},
) => {
  const minted: unknown[] = [];
  return {
    minted,
    run: createStageRoute({
      store: {
        readStage: async () => ({
          capture: {
            stageCredentialHash: credentialHash(secret),
            observerRevokedAt: revokedAt,
            completedAt: null,
            stoppedAt: null,
            heartbeatStale: false,
            captureDeadlineExpired: false,
            ...over,
          },
          round: {
            id: 'r',
            status: 'opening',
            startedAt: null,
            completedAt: null,
            outcome: null,
            currentStage: null,
            botInterjections: false,
            control: { governedUntil: null, lapses: [], confirmedUntil: null },
            rules,
            participants: [],
            checkpoint: emptyRuntimeCheckpointFor(rules),
            segments: [],
            ...round,
          },
          roomName: 'room',
          seats: [],
        }),
      },
      observerToken: async (room: string, access: unknown) => {
        minted.push([room, access]);
        return 'token';
      },
      livekitUrlFor: () => 'wss://lk.test',
      now: () => 1000,
      nextId: () => 'id',
    } as unknown as Deps),
  };
};
const ask = (credential?: string) =>
  new Request('https://d.test/api/stage/b', {
    headers: credential ? { 'x-stage-credential': credential } : {},
  });

describe('stage route', () => {
  test('without the credential it answers as if nothing exists', async () => {
    const { run, minted } = route();
    const answers = await Promise.all([
      run(ask(), 'b'),
      run(ask('wrong'), 'b'),
    ]);
    assert({
      given: 'no credential and a wrong one',
      should: 'answer 404 and mint no token',
      actual: [answers.map((a) => a.status), minted],
      expected: [[404, 404], []],
    });
  });
  test('a stale heartbeat tells the stage to end, and only its own stage', async () => {
    const { run, minted } = route({ heartbeatStale: true });
    const [held, stranger] = await Promise.all([
      run(ask(secret), 'b'),
      run(ask('wrong'), 'b'),
    ]);
    assert({
      given: 'no control plane lately, with the credential and without',
      should: 'say 410 to the credential alone, minting nothing',
      actual: [held.status, stranger.status, minted],
      expected: [410, 404, []],
    });
  });
  test('a stopped or completed Broadcast refuses even the right credential', async () => {
    const answers = await Promise.all([
      route({ stoppedAt: new Date(1) }).run(ask(secret), 'b'),
      route({ completedAt: new Date(1) }).run(ask(secret), 'b'),
    ]);
    assert({
      given: 'a takedown and a finished Broadcast',
      should: 'refuse',
      actual: answers.map((a) => a.status),
      expected: [404, 404],
    });
  });
  test('a Round that is over gets no observer token', async () => {
    const running = route();
    const over = route({}, null, {
      status: 'completed',
      startedAt: '2026-11-11T23:00:00.000Z',
      completedAt: '2026-11-12T00:00:00.000Z',
      outcome: null,
    });
    const [live, ended] = await Promise.all([
      running.run(ask(secret), 'b'),
      over.run(ask(secret), 'b'),
    ]);
    assert({
      given:
        'the right credential for a running Round and for one that is over',
      should:
        'name the room for the running Round alone, so nothing observes a post-round call',
      actual: [
        live.status,
        running.minted.length,
        ended.status,
        ((await ended.json()) as { room: unknown }).room,
        over.minted,
      ],
      expected: [200, 1, 200, null, []],
    });
  });
});

test('an expired admitted capture deadline ends only its credentialed stage and mints no observer grant', async () => {
  const { run, minted } = route({ captureDeadlineExpired: true });
  const own = await run(ask(secret), 'b'),
    stranger = await run(ask('wrong'), 'b');
  assert({
    given:
      'a finite capture obligation expired while the logical Round remains running',
    should:
      'return410 only to its stage and404 to a stranger, with no token minted',
    actual: [own.status, stranger.status, minted],
    expected: [410, 404, []],
  });
});
