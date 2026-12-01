import { instantMs } from '@daisy/clock';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { assertRejects } from '@daisy/errors/testing';
import { createFloorGuardClient } from './guard-client';
import { createMediaWorkerAuthentication } from './worker-auth';
setupRitewayBun();

const roundId = 'r'.repeat(24);
const sessionId = 's'.repeat(24);
const guardId = 'g'.repeat(24);
const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
  'base64url',
);
const now = instantMs('2026-11-29T12:00:00.000Z');
const authentication = createMediaWorkerAuthentication({
  secret,
  now: () => now,
});
const credential = {
  sessionId,
  room: 'a'.repeat(24),
  urls: ['http://127.0.0.1:7880'],
  token: 'room-token',
  governedForMs: 4_000,
};
const client = (answer: () => Response, seen: unknown[] = []) =>
  createFloorGuardClient({
    url: 'http://127.0.0.1:3000/',
    guardId,
    authentication,
    fetch: async (url, init) => {
      seen.push([url, init.headers, init.body]);
      return answer();
    },
    deadlineSignal: () => new AbortController().signal,
  });

test('the guard asks its own signed route and reads one credential', async () => {
  const seen: unknown[] = [];
  const reply = await client(() => Response.json(credential), seen).credential({
    roundId,
    sessionId,
    closed: true,
  });
  const [url, headers, body] = seen[0] as [
    string,
    Record<string, string>,
    string,
  ];
  assert({
    given: 'a credential request',
    should:
      'send a request web verifies as this guard’s, and return the credential',
    actual: [
      url,
      authentication.verifyGuard({
        method: 'POST',
        path: new URL(url).pathname,
        body,
        timestamp: headers['x-daisy-media-timestamp']!,
        signature: headers['x-daisy-media-signature']!,
      }),
      JSON.parse(body),
      reply,
    ],
    expected: [
      `http://127.0.0.1:3000/api/internal/media/${roundId}/guard`,
      { serviceId: `media-floor-guard:${guardId}`, guardId, roundId },
      { guardId, sessionId, closed: true },
      credential,
    ],
  });
});

test('a reply for another session, or a refusal, is no credential', async () => {
  await assertRejects({
    given: 'a credential for another session',
    should: 'refuse it as unavailable',
    actual: () =>
      client(() =>
        Response.json({ ...credential, sessionId: 'x'.repeat(24) }),
      ).credential({ roundId, sessionId, closed: false }),
    code: 'INFRASTRUCTURE',
  });
  await assertRejects({
    given: 'an ended session web refuses',
    should: 'say it was refused',
    actual: () =>
      client(() => new Response(null, { status: 409 })).credential({
        roundId,
        sessionId,
        closed: false,
      }),
    code: 'CONFLICT',
  });
});
