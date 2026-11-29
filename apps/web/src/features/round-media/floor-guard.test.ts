import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { nowMs, fixedClock } from '@daisy/clock';
import { noopErrorReporter } from '@daisy/observability';
import { createMediaWorkerAuthentication } from '@daisy/media/internal';
import { assertRejects } from '@daisy/errors/testing';
import { FLOOR_GUARD_CREDENTIAL_MS } from '@daisy/protocol/floor-guard';
import { silentLogger } from '../../server/test-loggers.test-support';
import { createFloorGuardBroker } from './floor-guard-credential';
import { createFloorGuardHandlers } from './floor-guard-handlers';
setupRitewayBun();

const roundId = 'r'.repeat(24);
const sessionId = 's'.repeat(24);
const roomName = 'a'.repeat(24);
const guardId = 'g'.repeat(24);

const brokerWith = (
  room: { roomName: string; ended: boolean } | null,
  calls: unknown[] = [],
) =>
  createFloorGuardBroker({
    rooms: {
      readGuardedRoom: async (input) => {
        calls.push(['read', input]);
        return room;
      },
      renewFloorGovernance: async () => ({ governedUntilMs: 0 }),
    },
    media: {
      guardToken: async (name, ttlSeconds) => {
        calls.push(['token', name, ttlSeconds]);
        return 'room-token';
      },
      apiUrls: ['http://127.0.0.1:7880'],
    },
    deadline: (work) => work,
    governedForMs: () => 4_000,
    resumeFloor: (id) => void calls.push(['resume', id]),
  });

describe('createFloorGuardBroker', () => {
  test('a live session gets a token for its own room alone', async () => {
    const calls: unknown[] = [];
    const credential = await brokerWith(
      { roomName, ended: false },
      calls,
    ).credential(roundId, { sessionId, closed: false });
    assert({
      given: 'a live session',
      should:
        'sign room administration for its current room, for the credential’s lifetime, without asking for a floor',
      actual: [credential, calls.slice(1)],
      expected: [
        {
          sessionId,
          room: roomName,
          urls: ['http://127.0.0.1:7880'],
          token: 'room-token',
          governedForMs: 4_000,
        },
        [['token', roomName, FLOOR_GUARD_CREDENTIAL_MS / 1_000]],
      ],
    });
  });

  test('a close the guard reports asks for that Round’s floor', async () => {
    const calls: unknown[] = [];
    await brokerWith({ roomName, ended: false }, calls).credential(roundId, {
      sessionId,
      closed: true,
    });
    assert({
      given: 'the guard reporting it closed microphones in a lapse now over',
      should: 'ask for the floor, so the engine reopens what it grants',
      actual: calls.filter((call) => (call as unknown[])[0] === 'resume'),
      expected: [['resume', roundId]],
    });
  });

  test('an ended or unknown session gets nothing', async () => {
    await assertRejects({
      given: 'an ended session',
      should: 'refuse, with nothing left to guard',
      actual: () =>
        brokerWith({ roomName, ended: true }).credential(roundId, {
          sessionId,
          closed: true,
        }),
      code: 'CONFLICT',
    });
    await assertRejects({
      given: 'a session not in this Round',
      should: 'refuse as not found',
      actual: () =>
        brokerWith(null).credential(roundId, { sessionId, closed: false }),
      code: 'NOT_FOUND',
    });
  });
});

describe('createFloorGuardHandlers', () => {
  const clock = fixedClock('2026-11-29T12:00:00.000Z');
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString('base64url');
  const authentication = createMediaWorkerAuthentication({
    secret,
    now: () => nowMs(clock),
  });
  const path = `/api/internal/media/${roundId}/guard`;
  const handlers = (asked: unknown[]) =>
    createFloorGuardHandlers({
      logger: silentLogger,
      reporter: noopErrorReporter,
      authentication: () => authentication,
      broker: () => ({
        credential: async (round, request) => {
          asked.push([round, request]);
          return {
            sessionId: request.sessionId,
            room: roomName,
            urls: ['http://127.0.0.1:7880'],
            token: 'room-token',
            governedForMs: 4_000,
          };
        },
      }),
    });
  const request = (body: string, signedPath = path, sentPath = path) => {
    const signed = authentication.sign({
      method: 'POST',
      path: signedPath,
      body,
    });
    return new Request(`http://localhost${sentPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-daisy-media-timestamp': signed.timestamp,
        'x-daisy-media-signature': signed.signature,
      },
      body,
    });
  };

  test('a signed guard request is answered with its credential', async () => {
    const asked: unknown[] = [];
    const response = await handlers(asked).handle(
      request(JSON.stringify({ guardId, sessionId, closed: false })),
    );
    assert({
      given: 'a signed guard request for one session',
      should: 'answer that session’s credential for the signed Round',
      actual: [response.status, (await response.json()).room, asked],
      expected: [
        200,
        roomName,
        [[roundId, { guardId, sessionId, closed: false }]],
      ],
    });
  });

  test('anything else is refused before a credential is minted', async () => {
    const asked: unknown[] = [];
    const capturePath = `/api/internal/media/${roundId}/capture/token`;
    const statuses = await Promise.all(
      [
        request(
          JSON.stringify({ guardId, sessionId, closed: false }),
          capturePath,
        ),
        request(
          JSON.stringify({ guardId, sessionId, extra: 1, closed: false }),
        ),
        request(JSON.stringify({ guardId, sessionId })),
        new Request(`http://localhost${path}`, {
          method: 'POST',
          body: JSON.stringify({ guardId, sessionId, closed: false }),
        }),
      ].map(async (sent) => (await handlers(asked).handle(sent)).status),
    );
    assert({
      given:
        'a capture-signed path, an unknown field, a missing field and an unsigned request',
      should: 'refuse each, minting nothing',
      actual: [
        statuses.every((status) => status >= 400 && status < 500),
        asked,
      ],
      expected: [true, []],
    });
  });
});
