import { instantMs, fixedClock } from '@daisy/clock';
import { virtualClock } from '@daisy/clock/testing';
import {
  signOperatorRequest,
  verifyOperatorRequest,
} from '@daisy/auth/operator-signature';
import { quietBusinessOverview } from '@daisy/protocol/business-overview-testing';
import { matchOperatorRoute } from '@daisy/protocol/operator';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createOperatorClient, type OperatorFetch } from './client';

setupRitewayBun();

const operatorRef = 'o'.repeat(24);
const userId = 'u'.repeat(24);
const commandId = 'c'.repeat(24);
const key = new Uint8Array(32).fill(7);
const config = {
  baseUrl: 'http://operator.test:8081',
  keyId: 'admin1',
  key,
  audience: 'daisy-web:local',
};
const now = '2026-10-27T12:00:00.000Z';
/** A PUT's signing time, recorded before the send (ADR 0077), not the clock's now. */
const signedAt = '2026-10-27T11:59:58.000Z';

/** Each call draws the next byte pattern, so nonces are distinguishable. */
const countingRandom = () => {
  let draw = 0;
  return (length: number) => new Uint8Array(length).fill((draw += 1));
};

type Captured = { readonly url: string; readonly init: RequestInit };
/** The client's request bound runs on this; a test moves it. */
const clock = virtualClock();

const clientWith = (
  answer: (captured: Captured) => Promise<Response>,
  timeoutMs = 5_000,
) => {
  const sent: Captured[] = [];
  const fetch: OperatorFetch = (url, init) => {
    sent.push({ url, init });
    return answer({ url, init });
  };
  const client = createOperatorClient({
    config,
    clock: fixedClock(now),
    random: countingRandom(),
    fetch,
    timeoutMs,
    waits: clock,
  });
  return { client, sent };
};

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

const applied = {
  commandId,
  outcome: 'changed',
  accessState: 'approved',
  accessRevision: 2,
  mail: 'queued',
} as const;

const command = {
  v: 1,
  commandId,
  state: 'approved',
  expectedRevision: 1,
  adminAuditHead: 'a'.repeat(64),
} as const;

const headersOf = (init: RequestInit) =>
  Object.fromEntries(new Headers(init.headers).entries());

describe('the signing operator client', () => {
  test('signs each request with the shared signer', async () => {
    const { client, sent } = clientWith(() => json(200, applied));
    await client.setBetaAccess(operatorRef, userId, command, signedAt);
    const [request] = sent;
    const body = new TextEncoder().encode(String(request?.init.body));
    const expected = signOperatorRequest(
      {
        audience: config.audience,
        method: 'PUT',
        path: `/operator/v1/accounts/${userId}/beta-access`,
        query: [],
        keyId: config.keyId,
        timestamp: String(instantMs(signedAt)),
        nonce: Buffer.from(new Uint8Array(16).fill(1)).toString('base64url'),
        operatorRef,
        body,
      },
      key,
    );
    const headers = headersOf(request?.init ?? {});
    assert({
      given: 'a beta access command recorded as signed two seconds ago',
      should:
        'sign it at that recorded time with the canonical headers and send the JSON body',
      actual: {
        url: request?.url,
        method: request?.init.method,
        signed: Object.fromEntries(
          Object.keys(expected).map((name) => [name, headers[name]]),
        ),
        contentType: headers['content-type'],
        body: JSON.parse(String(request?.init.body)),
      },
      expected: {
        url: `${config.baseUrl}/operator/v1/accounts/${userId}/beta-access`,
        method: 'PUT',
        signed: expected,
        contentType: 'application/json',
        body: command,
      },
    });
  });

  test('a request the participant app verifies', async () => {
    const { client, sent } = clientWith(() =>
      json(200, { items: [], nextCursor: null }),
    );
    await client.listAccounts(operatorRef, {
      access: 'pending',
      cursor: 'next page',
      limit: 20,
    });
    const [request] = sent;
    const url = new URL(request?.url ?? '');
    assert({
      given: 'a page request with a cursor that needs encoding',
      should: 'pass the real verifier with the operator reference',
      actual: verifyOperatorRequest({
        audience: config.audience,
        method: 'GET',
        path: url.pathname,
        query: [...url.searchParams.entries()],
        headers: Object.entries(headersOf(request?.init ?? {})),
        body: new Uint8Array(),
        keys: new Map([[config.keyId, key]]),
        nowMs: instantMs(now),
      }),
      expected: {
        ok: true,
        keyId: config.keyId,
        operatorRef,
        nonce: Buffer.from(new Uint8Array(16).fill(1)).toString('base64url'),
        timestampMs: instantMs(now),
      },
    });
  });

  test('a retry is signed with a fresh nonce', async () => {
    const { client, sent } = clientWith(() => json(200, applied));
    await client.setBetaAccess(operatorRef, userId, command, signedAt);
    await client.setBetaAccess(operatorRef, userId, command, signedAt);
    const nonces = sent.map(({ init }) => headersOf(init)['daisy-nonce']);
    assert({
      given: 'the same command sent twice',
      should: 'carry two different 22-character nonces',
      actual: [new Set(nonces).size, nonces.map((nonce) => nonce?.length)],
      expected: [2, [22, 22]],
    });
  });
});

describe('operator response outcomes', () => {
  const outcomeOf = async (answer: () => Promise<Response>) =>
    (
      await clientWith(answer).client.setBetaAccess(
        operatorRef,
        userId,
        command,
        signedAt,
      )
    ).kind;

  test('a well-formed result', async () => {
    assert({
      given: 'a 200 holding the closed result',
      should: 'return it',
      actual: await clientWith(() => json(200, applied)).client.setBetaAccess(
        operatorRef,
        userId,
        command,
        signedAt,
      ),
      expected: { kind: 'ok', value: applied },
    });
  });

  test('every definite refusal', async () => {
    const refusals = [
      ['VALIDATION', 400],
      ['AUTHENTICATION', 401],
      ['AUTHORIZATION', 403],
      ['NOT_FOUND', 404],
      ['CONFLICT', 409],
      ['PAYLOAD_TOO_LARGE', 413],
      // The age refusal (ISSUE-664): definite, nothing written.
      ['INVARIANT', 422],
    ] as const;
    const actual = [];
    for (const [code, status] of refusals)
      actual.push(
        await clientWith(() =>
          json(status, { error: { code } }),
        ).client.setBetaAccess(operatorRef, userId, command, signedAt),
      );
    assert({
      given: 'each refusal the API makes before or instead of a change',
      should: 'name its code',
      actual,
      expected: refusals.map(([code]) => ({ kind: 'rejected' as const, code })),
    });
  });

  test('anything that leaves the outcome open', async () => {
    assert({
      given:
        'an infrastructure or internal error, a code at the wrong status, a malformed result or a network error',
      should: 'treat the outcome as unknown',
      actual: [
        await outcomeOf(() => json(503, { error: { code: 'INFRASTRUCTURE' } })),
        await outcomeOf(() => json(500, { error: { code: 'INTERNAL' } })),
        await outcomeOf(() => json(500, { error: { code: 'CONFLICT' } })),
        await outcomeOf(() => json(200, { ...applied, outcome: 'maybe' })),
        await outcomeOf(() =>
          Promise.resolve(new Response('not json', { status: 200 })),
        ),
        await outcomeOf(() => Promise.reject(new TypeError('fetch failed'))),
      ],
      expected: Array(6).fill('unknown'),
    });
  });

  test('a request outliving its timeout ends on the client signal', async () => {
    let signal: AbortSignal | null = null;
    // This fetch settles only when the signal the client passed aborts.
    const { client } = clientWith(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          signal = init.signal ?? null;
          signal?.addEventListener('abort', () => reject(signal?.reason));
        }),
      1,
    );
    const outcome = await clock.run(
      client.setBetaAccess(operatorRef, userId, command, signedAt),
    );
    assert({
      given: 'a participant that never answers, with a 1 ms timeout',
      should:
        'abort through the signal the client gave fetch and leave the outcome unknown',
      actual: [outcome.kind, (signal as AbortSignal | null)?.aborted ?? null],
      expected: ['unknown', true],
    });
  });

  test('a command read back for reconciliation', async () => {
    const stored = {
      action: 'account.beta_access.update',
      result: applied,
      mailState: 'sent',
    };
    const { client, sent } = clientWith(() => json(200, stored));
    assert({
      given: 'the stored receipt of a command',
      should: 'read it from the command route',
      actual: [
        await client.readCommand(operatorRef, commandId),
        new URL(sent[0]?.url ?? '').pathname,
        sent[0]?.init.method,
      ],
      expected: [
        { kind: 'ok', value: stored },
        `/operator/v1/commands/${commandId}`,
        'GET',
      ],
    });
  });
});

describe('profile photo reads (ADR 0143)', () => {
  test('the queue and one photo are read from their own routes', async () => {
    const photoId = 'p'.repeat(24);
    const photo = {
      photoId,
      status: 'in_review',
      version: 2,
      imageWebpBase64: 'UklGRg==',
    };
    const answers = [json(200, { items: [] }), json(200, photo)];
    const { client, sent } = clientWith(() => answers.shift()!);
    const queue = await client.listProfilePhotoReviews(operatorRef);
    const read = await client.readProfilePhoto(operatorRef, photoId);
    assert({
      given: 'a queue read and a photo read',
      should: 'GET each at the route the participant app answers',
      actual: [
        queue,
        read,
        sent.map(({ url, init }) => {
          const path = new URL(url).pathname;
          return [init.method, matchOperatorRoute('GET', path)];
        }),
      ],
      expected: [
        { kind: 'ok', value: { items: [] } },
        { kind: 'ok', value: photo },
        [
          ['GET', { route: 'listProfilePhotoReviews', id: null }],
          ['GET', { route: 'readProfilePhoto', id: photoId }],
        ],
      ],
    });
  });
});

describe('the operator client reading the business overview (docs/operations/business-overview.md)', () => {
  test('asks for one window and trusts only a strict overview', async () => {
    const { client, sent } = clientWith(() => json(200, quietBusinessOverview));
    const read = await client.readBusinessOverview(operatorRef, 28);
    assert({
      given: 'a participant app answering the 28-day overview',
      should: 'sign a GET for that window and return the aggregates',
      actual: [sent[0]?.init.method, sent[0]?.url, read],
      expected: [
        'GET',
        'http://operator.test:8081/operator/v1/business-overview?days=28',
        { kind: 'ok', value: quietBusinessOverview },
      ],
    });
  });

  test('an answer carrying anything beyond the contract is unknown', async () => {
    const { client } = clientWith(() =>
      json(200, { ...quietBusinessOverview, usernames: ['ada'] }),
    );
    assert({
      given: 'an overview with a field the contract does not name',
      should: 'refuse to trust it, so no member detail can ride along',
      actual: await client.readBusinessOverview(operatorRef, 28),
      expected: { kind: 'unknown' },
    });
  });
});
