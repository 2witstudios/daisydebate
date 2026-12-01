import { virtualClock } from '@daisy/clock/testing';
import { instantMs } from '@daisy/clock';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createResendSender } from '../mail/resend-sender';
import type { EmailMessage } from '../mail/types';
import { createMailIntentDelivery } from './mail-delivery';
import { MAIL_MAX_ATTEMPTS } from '../mail/retry-policy';

setupRitewayBun();

type Delivery = Awaited<
  ReturnType<
    Parameters<
      typeof createMailIntentDelivery
    >[0]['store']['readMailIntentDelivery']
  >
>;
type Settled = { id: string; token: string; outcome: unknown };

const invitationRead = (
  sendBefore: string,
): Extract<Delivery, { kind: 'beta-invitation' }> => ({
  kind: 'beta-invitation',
  sendBefore,
  readGrant: async () => ({ email: 'invitee@example.test', claimed: null }),
  readAccount: async () => null,
  readVerifiedAccounts: async () => [],
});

const scripted = (input: {
  delivery: Delivery;
  purpose?: 'beta-approved' | 'beta-invitation' | 'member-invitation';
  attempts?: number;
  deliver?: (message: EmailMessage) => Promise<'sent' | 'suppressed'>;
  ownerAddress?: string;
  now?: () => string;
}) => {
  const sent: EmailMessage[] = [];
  const settled: Settled[] = [];
  const postponed: unknown[] = [];
  const delivery = createMailIntentDelivery({
    store: {
      claimMailIntents: async () => [
        {
          id: 'intent-1',
          purpose: input.purpose ?? 'beta-approved',
          attempts: input.attempts ?? 1,
          token: 'tok',
        },
      ],
      readMailIntentDelivery: async () => input.delivery,
      settleMailIntent: async (settle) => {
        settled.push(settle);
        return true;
      },
      postponeMailIntent: async (postpone) => {
        postponed.push(postpone);
        return true;
      },
    },
    deliver:
      input.deliver ??
      (async (message) => {
        sent.push(message);
        return 'sent';
      }),
    ownerAddress: input.ownerAddress,
    appUrl: 'https://daisy.example.com',
    nextToken: () => 'tok',
    now: input.now ?? (() => '2026-10-26T00:00:00.000Z'),
    failed: () => {},
  });
  return { delivery, sent, settled, postponed };
};

describe('mail intent delivery (ADR 0075)', () => {
  test('fresh approval facts preserve cancellation precedence', async () => {
    const outcomes = [];
    for (const recipient of [
      null,
      { email: null, username: 'mia', state: 'revoked' },
      { email: 'm@daisy.invalid', username: '', state: 'approved' },
      { email: 'm@daisy.invalid', username: 'mia', state: 'revoked' },
      { email: 'm@daisy.invalid', username: 'mia', state: null },
      { email: 'm@daisy.invalid', username: 'mia', state: 'approved' },
    ]) {
      const { delivery, sent, settled } = scripted({
        delivery: { kind: 'beta-approved', recipient },
      });
      await delivery.run(10);
      outcomes.push([sent.length, settled[0]?.outcome]);
    }
    assert({
      given:
        'missing identity, missing address/name, revoked, absent or approved access',
      should:
        'prefer recipient-gone, then not-owed, and send only the current approved identity',
      actual: outcomes,
      expected: [
        [0, { kind: 'cancelled', errorCode: 'recipient-gone' }],
        [0, { kind: 'cancelled', errorCode: 'recipient-gone' }],
        [0, { kind: 'cancelled', errorCode: 'recipient-gone' }],
        [0, { kind: 'cancelled', errorCode: 'not-owed' }],
        [0, { kind: 'cancelled', errorCode: 'not-owed' }],
        [1, { kind: 'sent' }],
      ],
    });
  });

  test('empty digest and closed or expired Club invitations are not owed', async () => {
    const base = {
      kind: 'club-invitation' as const,
      to: 'invitee@example.test',
      clubName: 'Club',
      manager: 'Manager',
      organizationId: 'club',
      invitationId: 'invitation',
      closed: false,
      expiresAt: '2026-10-26T00:00:00.000001Z',
      observedAt: '2026-10-26T00:00:00.000000Z',
    };
    const outcomes = [];
    for (const delivery of [
      { kind: 'owner-digest' as const, newRequests: 0, waiting: 5 },
      { ...base, closed: true },
      { ...base, expiresAt: base.observedAt },
      { ...base, expiresAt: '2026-10-25T23:59:59.999999Z' },
      base,
    ]) {
      const app = scripted({ delivery });
      await app.delivery.run(10);
      outcomes.push([app.sent.length, app.settled[0]?.outcome]);
    }
    assert({
      given:
        'empty digest without configured address, closed Club, expired or exactly-expiring invitation, and invitation one microsecond before expiry',
      should:
        'preserve not-owed precedence and strict database-time expiry, sending only the open unexpired invitation',
      actual: outcomes,
      expected: [
        [0, { kind: 'cancelled', errorCode: 'not-owed' }],
        [0, { kind: 'cancelled', errorCode: 'not-owed' }],
        [0, { kind: 'cancelled', errorCode: 'not-owed' }],
        [0, { kind: 'cancelled', errorCode: 'not-owed' }],
        [1, { kind: 'sent' }],
      ],
    });
  });

  test('an approval goes to the member under the intent id', async () => {
    const { delivery, sent, settled } = scripted({
      delivery: {
        kind: 'beta-approved',
        recipient: {
          email: 'm@daisy.invalid',
          username: 'mia',
          state: 'approved',
        },
      },
    });
    const count = await delivery.run(10);
    assert({
      given: 'a due approval for an approved member',
      should:
        'send it to their current address, keyed by the intent, and settle it sent',
      actual: {
        count,
        to: sent[0]?.to,
        key: sent[0]?.idempotencyKey,
        play: sent[0]?.text.includes('https://daisy.example.com/play'),
        settled: settled.map(({ outcome }) => outcome),
      },
      expected: {
        count: 1,
        to: 'm@daisy.invalid',
        key: 'intent-1',
        play: true,
        settled: [{ kind: 'sent' }],
      },
    });
  });

  test('mail that is no longer owed, or has nowhere to go, is cancelled unsent', async () => {
    const outcomes = [];
    for (const input of [
      { delivery: { kind: 'recipient-gone' } as const },
      { delivery: { kind: 'not-owed' } as const },
      {
        delivery: { kind: 'owner-digest', newRequests: 2, waiting: 5 } as const,
      },
    ]) {
      const { delivery, sent, settled } = scripted(input);
      await delivery.run(10);
      outcomes.push([sent.length, settled[0]?.outcome]);
    }
    assert({
      given:
        'an erased recipient, a revoked approval and a digest with no owner address',
      should: 'send nothing and cancel each with its reason',
      actual: outcomes,
      expected: [
        [0, { kind: 'cancelled', errorCode: 'recipient-gone' }],
        [0, { kind: 'cancelled', errorCode: 'not-owed' }],
        [0, { kind: 'cancelled', errorCode: 'unconfigured' }],
      ],
    });
  });

  test('the owner digest goes to the configured address and links to the console', async () => {
    const { delivery, sent } = scripted({
      delivery: { kind: 'owner-digest', newRequests: 2, waiting: 5 },
      ownerAddress: 'owner@daisy.invalid',
    });
    await delivery.run(10);
    assert({
      given: 'a due digest and a configured owner address',
      should: 'send the counts to the owner with the pending accounts link',
      actual: [
        sent[0]?.to,
        sent[0]?.subject,
        sent[0]?.text.includes('http://localhost:4800/accounts?access=pending'),
      ],
      expected: [
        'owner@daisy.invalid',
        '2 accounts joined the beta list',
        true,
      ],
    });
  });

  test('a failed send retries with backoff, then fails for good', async () => {
    const failing = async () => {
      throw new Error('provider down');
    };
    const member = {
      kind: 'beta-approved',
      recipient: {
        state: 'approved',
        email: 'm@daisy.invalid',
        username: 'mia',
      },
    } as const;
    const early = scripted({ delivery: member, deliver: failing, attempts: 2 });
    const last = scripted({ delivery: member, deliver: failing, attempts: 8 });
    const suppressed = scripted({
      delivery: member,
      deliver: async () => 'suppressed',
    });
    for (const { delivery } of [early, last, suppressed])
      await delivery.run(10);
    assert({
      given:
        'a provider failure on attempt 2, on the last attempt, and a suppressed recipient',
      should: 'retry a minute later, then fail, and cancel the suppressed send',
      actual: [early, last, suppressed].map(
        ({ settled }) => settled[0]?.outcome,
      ),
      expected: [
        {
          kind: 'retry',
          errorCode: 'delivery',
          nextAttemptAt: '2026-10-26T00:01:00.000Z',
        },
        { kind: 'failed', errorCode: 'delivery' },
        { kind: 'cancelled', errorCode: 'suppressed' },
      ],
    });
  });
});

test('an intent whose read fails never aborts the batch, and stops at the attempt cap (ISSUE-656)', async () => {
  const settled: Settled[] = [];
  const sent: string[] = [];
  const failures: unknown[] = [];
  const delivery = createMailIntentDelivery({
    store: {
      claimMailIntents: async () => [
        {
          id: 'erased',
          purpose: 'beta-invitation',
          attempts: 1,
          token: 't1',
        },
        {
          id: 'owed',
          purpose: 'beta-approved',
          attempts: 1,
          token: 't2',
        },
        {
          id: 'unreadable',
          purpose: 'beta-approved',
          attempts: MAIL_MAX_ATTEMPTS,
          token: 't3',
        },
      ],
      readMailIntentDelivery: async (id) => {
        if (id === 'erased')
          return {
            ...invitationRead('2099-01-01T00:00:00.000Z'),
            kind: 'beta-invitation' as const,
            readGrant: async () => {
              throw new Error('read failed');
            },
          };
        if (id !== 'owed') throw new Error('read failed');
        return {
          kind: 'beta-approved',
          recipient: {
            email: 'm@daisy.invalid',
            username: 'mia',
            state: 'approved',
          },
        };
      },
      settleMailIntent: async (settle) => {
        settled.push(settle);
        return true;
      },
      postponeMailIntent: async () => true,
    },
    deliver: async (message) => {
      sent.push(message.idempotencyKey ?? '');
      return 'sent';
    },
    ownerAddress: undefined,
    appUrl: 'https://daisy.example.com',
    nextToken: () => 'tok',
    now: () => '2026-10-26T00:00:00.000Z',
    failed: (error) => failures.push(error),
  });
  const count = await delivery.run(10);
  assert({
    given:
      'a batch whose first intent cannot be read, a deliverable one, and one unreadable at the attempt cap',
    should:
      'retry the first with backoff, still send the second, fail the third for good, and report both read failures',
    actual: {
      count,
      sent,
      failures: failures.map((error) => (error as Error).message),
      outcomes: settled.map(({ id, outcome }) => [
        id,
        (outcome as { kind: string }).kind,
      ]),
    },
    expected: {
      count: 3,
      sent: ['owed'],
      failures: ['read failed', 'read failed'],
      outcomes: [
        ['erased', 'retry'],
        ['owed', 'sent'],
        ['unreadable', 'failed'],
      ],
    },
  });
});

test('invitation exhaustion distinguishes definitive rejection from uncertain provider acceptance', async () => {
  const outcomes = [];
  for (const response of ['lost', 'rejected', 'malformed-success'] as const) {
    const sender = createResendSender({
      waits: virtualClock(),
      apiKey: 'test-key',
      nowMs: () => instantMs('2026-11-06T00:00:00.000Z'),
      from: 'test@example.test',
      ids: { next: () => 'id' },
      fetch: async () => {
        if (response === 'lost') throw new Error('connection lost');
        return response === 'rejected'
          ? new Response('{}', { status: 400 })
          : new Response('{}', { status: 200 });
      },
    });
    const { delivery, settled } = scripted({
      purpose: 'beta-invitation',
      delivery: invitationRead('2099-01-01T00:00:00.000Z'),
      attempts: MAIL_MAX_ATTEMPTS,
      deliver: async (message) => {
        await sender.send(message);
        return 'sent';
      },
    });
    await delivery.run(1);
    outcomes.push(settled[0]?.outcome);
  }
  assert({
    given:
      'exhausted invitation attempts with a lost reply, definite HTTP rejection or malformed accepted reply',
    should: 'preserve uncertainty unless rejection is proven',
    actual: outcomes,
    expected: [
      { kind: 'failed', errorCode: 'delivery-unknown' },
      { kind: 'failed', errorCode: 'delivery' },
      { kind: 'failed', errorCode: 'delivery-unknown' },
    ],
  });
});

test('an invitation outside its provider idempotency window stays unknown without another send', async () => {
  const { delivery, sent, settled } = scripted({
    purpose: 'beta-invitation',
    delivery: invitationRead('2026-10-25T23:00:00.000Z'),
    attempts: 2,
  });
  await delivery.run(1);
  assert({
    given: 'an invitation resumed after its bounded send window',
    should:
      'make no provider call and retain unknown delivery while leaving preapproval alone',
    actual: [sent.length, settled.map(({ outcome }) => outcome)],
    expected: [0, [{ kind: 'failed', errorCode: 'delivery-unknown' }]],
  });
});

test('a member invitation waits behind one claimed first, and an untried one at its deadline is plainly unsent (LAUNCH-13.2)', async () => {
  const read = (sendBefore: string, addressBusy: boolean): Delivery => ({
    kind: 'member-invitation',
    sendBefore,
    open: true,
    to: 'friend@example.test',
    inviter: 'ana',
    inviterAccount: {
      userId: 'u'.repeat(24),
      actorId: 'a'.repeat(24),
      member: true,
      erased: false,
      revision: 1,
      beta: { state: 'approved', revision: 2 },
      ageBand: 'adult',
      restricted: false,
    },
    inviterAdult: true,
    addressAccounts: [],
    addressMailedRecently: false,
    addressBusy,
  });
  const waiting = scripted({
    purpose: 'member-invitation',
    delivery: read('2026-10-27T00:00:00.000Z', true),
  });
  await waiting.delivery.run(10);
  const lateFirst = scripted({
    purpose: 'member-invitation',
    attempts: 1,
    delivery: read('2026-10-25T00:00:00.000Z', false),
  });
  await lateFirst.delivery.run(10);
  const lateRetry = scripted({
    purpose: 'member-invitation',
    attempts: 2,
    delivery: read('2026-10-25T00:00:00.000Z', false),
  });
  await lateRetry.delivery.run(10);
  assert({
    given:
      'an invitation behind an earlier claim to its address, one past its deadline never tried, and one past it after an attempt',
    should:
      'put the first back unspent for a minute, cancel the untried one as not owed, and mark the retried one perhaps sent',
    actual: {
      waiting: { postponed: waiting.postponed, settled: waiting.settled },
      lateFirst: lateFirst.settled.map(({ outcome }) => outcome),
      lateRetry: lateRetry.settled.map(({ outcome }) => outcome),
      sent: [waiting, lateFirst, lateRetry].map(({ sent }) => sent.length),
    },
    expected: {
      waiting: {
        postponed: [
          { id: 'intent-1', token: 'tok', until: '2026-10-26T00:01:00.000Z' },
        ],
        settled: [],
      },
      lateFirst: [{ kind: 'cancelled', errorCode: 'not-owed' }],
      lateRetry: [{ kind: 'failed', errorCode: 'delivery-unknown' }],
      sent: [0, 0, 0],
    },
  });
});

test('a member invitation reads the clock once at its deadline, so an untried one is never perhaps sent (ISSUE-1592)', async () => {
  const deadline = '2026-10-26T00:00:00.000Z';
  // The first reading falls just before the deadline, every later one at it.
  const readings = ['2026-10-25T23:59:59.999Z'];
  const firstTry = scripted({
    purpose: 'member-invitation',
    attempts: 1,
    now: () => readings.shift() ?? deadline,
    delivery: {
      kind: 'member-invitation',
      sendBefore: deadline,
      open: true,
      to: 'friend@example.test',
      inviter: 'ana',
      inviterAccount: {
        userId: 'u'.repeat(24),
        actorId: 'a'.repeat(24),
        member: true,
        erased: false,
        revision: 1,
        beta: { state: 'approved', revision: 2 },
        ageBand: 'adult',
        restricted: false,
      },
      inviterAdult: true,
      addressAccounts: [],
      addressMailedRecently: false,
      addressBusy: false,
    },
  });
  await firstTry.delivery.run(10);
  assert({
    given:
      'a first attempt whose clock reads just before its deadline, then at it',
    should: 'decide on one reading and send it, never mark it perhaps sent',
    actual: firstTry.settled.map(({ outcome }) => outcome),
    expected: [{ kind: 'sent' }],
  });
});
