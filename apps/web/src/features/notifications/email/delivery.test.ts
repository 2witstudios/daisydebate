import { virtualClock } from '@daisy/clock/testing';
import { instantMs, addMs } from '@daisy/clock';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createResendSender } from '../../mail/resend-sender';
import { MAIL_MAX_ATTEMPTS, mailRetryDelayMs } from '../../mail/retry-policy';
import type { EmailMessage } from '../../mail/types';
import { premiumOfferPrice } from '../../billing/premium-price';
import { createNotificationEmailDelivery } from './delivery';
import { verifyUnsubscribe } from './unsubscribe-token';

setupRitewayBun();

type Store = Parameters<typeof createNotificationEmailDelivery>[0]['store'];
type Delivery = Awaited<ReturnType<Store['readNotificationEmailDelivery']>>;
type Item = Extract<Delivery, { kind: 'send' }>['item'];
type Settled = Parameters<Store['settleNotificationEmail']>[0];
type Postponed = Parameters<Store['postponeNotificationEmail']>[0];

const NOW = '2026-11-10T12:00:00.000Z';
const SUBKEY = 'a'.repeat(64);

const about = (item: Item): Delivery => ({
  kind: 'send',
  to: 'judge@daisy.invalid',
  userId: 'judgeuser000000000000001',
  actorId: 'judgeactor00000000000001',
  item,
});

const invitation = about({
  id: 'n1',
  kind: 'room_invitation',
  roomId: 'room-1',
  seat: 'judge',
  host: 'coach',
  readAt: null,
  surfacedAt: NOW,
});

const trialUsed = about({
  id: 'n2',
  kind: 'premium_trial_used',
  roundId: 'round-1',
  trial: 'round_analysis',
  readAt: null,
  surfacedAt: NOW,
});

const decision = (analysis: boolean) =>
  about({
    id: 'n3',
    kind: 'round_decision_released',
    roundId: 'round-1',
    opponent: 'maya',
    analysis,
    readAt: null,
    surfacedAt: NOW,
  });

const scripted = (input: {
  delivery: Delivery | (() => Promise<Delivery>);
  attempts?: number;
  deliver?: (message: EmailMessage) => Promise<'sent' | 'suppressed'>;
  online?: boolean;
  /** Away mails already sent to the member today. */
  sentToday?: number;
  /** Away mails another worker holds for the member right now. */
  heldElsewhere?: number;
  offerStands?: boolean;
}) => {
  const asked: unknown[] = [];
  const sent: EmailMessage[] = [];
  const settled: Settled[] = [];
  const postponed: Postponed[] = [];
  const failures: unknown[] = [];
  const delivery = createNotificationEmailDelivery({
    store: {
      claimNotificationEmails: async () => [
        { id: 'job-1', attempts: input.attempts ?? 1, token: 'tok' },
      ],
      readNotificationEmailDelivery: async () =>
        typeof input.delivery === 'function'
          ? input.delivery()
          : input.delivery,
      settleNotificationEmail: async (settle) => {
        settled.push(settle);
        return true;
      },
      postponeNotificationEmail: async (postpone) => {
        postponed.push(postpone);
        return true;
      },
    },
    access: { canReadTournament: () => false },
    offerStands: async () => input.offerStands ?? true,
    spentSince: async (spent) => {
      asked.push(spent);
      return { sent: input.sentToday ?? 0, held: input.heldElsewhere ?? 0 };
    },
    isOnline: async () => input.online ?? false,
    deliver:
      input.deliver ??
      (async (message) => {
        sent.push(message);
        return 'sent';
      }),
    appUrl: 'https://daisy.example.com',
    unsubscribeSubkey: SUBKEY,
    nextToken: () => 'tok',
    now: () => NOW,
    failed: (error) => failures.push(error),
  });
  return { delivery, sent, settled, postponed, failures, asked };
};

const rejectingSender = (response: 'lost' | 'rejected') =>
  createResendSender({
    waits: virtualClock(),
    apiKey: 'test-key',
    nowMs: () => instantMs(NOW),
    from: 'test@example.test',
    ids: { next: () => 'id' },
    timeoutMs: 50,
    fetch: async () => {
      if (response === 'lost') throw new Error('connection lost');
      return new Response('{}', { status: 400 });
    },
  });

describe('notification email delivery (LAUNCH-11)', () => {
  test('an owed email is sent about its one moment, with its one-click unsubscribe', async () => {
    const { delivery, sent, settled } = scripted({ delivery: invitation });
    const count = await delivery.run(10);
    const message = sent[0];
    const header = message?.headers?.['List-Unsubscribe'] ?? '';
    const oneClick = new URL(header.slice(1, -1));
    const token = oneClick.searchParams.get('t') ?? '';
    assert({
      given: 'a due email about one invitation, its member away',
      should:
        'send its own subject line and a button to the Room under the job id, with RFC 8058 headers whose link verifies for that member, and settle it sent',
      actual: {
        count,
        to: message?.to,
        key: message?.idempotencyKey,
        post: message?.headers?.['List-Unsubscribe-Post'],
        path: oneClick.pathname,
        verified:
          verifyUnsubscribe(SUBKEY, {
            userId: oneClick.searchParams.get('u') ?? '',
            token,
          }) !== null,
        subject: message?.subject,
        roomLink: message?.text.includes(
          'https://daisy.example.com/rooms/room-1',
        ),
        settled: settled.map(({ id, token: lease, outcome }) => ({
          id,
          lease,
          outcome,
        })),
      },
      expected: {
        count: 1,
        to: 'judge@daisy.invalid',
        key: 'job-1',
        post: 'List-Unsubscribe=One-Click',
        path: '/api/notifications/unsubscribe',
        verified: true,
        subject: '@coach invited you to judge on Daisy',
        roomLink: true,
        settled: [{ id: 'job-1', lease: 'tok', outcome: { kind: 'sent' } }],
      },
    });
  });

  test('a job with nothing owed is cancelled unsent', async () => {
    const reasons = ['recipient-gone', 'not-owed'] as const;
    const results = [];
    for (const errorCode of reasons) {
      const { delivery, sent, settled } = scripted({
        delivery: { kind: 'cancel', errorCode },
      });
      await delivery.run(1);
      results.push({ sent: sent.length, outcome: settled[0]?.outcome });
    }
    assert({
      given:
        'an email whose member is gone, or whose moment is read, gone or no longer wanted',
      should: 'cancel it with that reason and send nothing',
      actual: results,
      expected: reasons.map((errorCode) => ({
        sent: 0,
        outcome: { kind: 'cancelled' as const, errorCode },
      })),
    });
  });

  test('a message request email names the requester and opens Messages', async () => {
    const channelId = 'private-dm-channel';
    const { delivery, sent } = scripted({
      delivery: about({
        id: 'n1',
        kind: 'dm_request',
        from: 'member',
        channelId,
        readAt: null,
        surfacedAt: NOW,
      }),
    });
    await delivery.run(1);
    const message = sent[0]!;
    assert({
      given: 'one standing message request and a recipient eligible for email',
      should:
        'send the public handle and event to the mail provider, with a link to Messages and no conversation identifier',
      actual: [
        message.subject,
        message.text.includes('https://daisy.example.com/messages'),
        [message.subject, message.text, message.html].some((part) =>
          part.includes(channelId),
        ),
      ],
      expected: ['@member sent you a message request', true, false],
    });
  });

  test('a member in Daisy is not emailed yet', async () => {
    const { delivery, sent, settled, postponed } = scripted({
      delivery: invitation,
      online: true,
    });
    const count = await delivery.run(1);
    assert({
      given: 'a due email whose member has Daisy open',
      should: 'send nothing and put it back for 15 minutes',
      actual: { count, sent: sent.length, settled, postponed },
      expected: {
        count: 1,
        sent: 0,
        settled: [],
        postponed: [
          { id: 'job-1', token: 'tok', until: '2026-11-10T12:15:00.000Z' },
        ],
      },
    });
  });

  test('a suppressed address cancels the job', async () => {
    const { delivery, settled } = scripted({
      delivery: invitation,
      deliver: async () => 'suppressed',
    });
    await delivery.run(1);
    assert({
      given: 'a recipient the transport suppresses',
      should: 'cancel the job as suppressed',
      actual: settled[0]?.outcome,
      expected: { kind: 'cancelled', errorCode: 'suppressed' },
    });
  });

  test('a failed send retries with backoff, then fails for good', async () => {
    const outcomes = [];
    for (const [response, attempts] of [
      ['rejected', 1],
      ['lost', 3],
      ['rejected', MAIL_MAX_ATTEMPTS],
      ['lost', MAIL_MAX_ATTEMPTS],
    ] as const) {
      const sender = rejectingSender(response);
      const { delivery, settled } = scripted({
        delivery: invitation,
        attempts,
        deliver: async (message) => {
          await sender.send(message);
          return 'sent';
        },
      });
      await delivery.run(1);
      outcomes.push(settled[0]?.outcome);
    }
    const at = (attempts: number) => addMs(NOW, mailRetryDelayMs(attempts));
    assert({
      given:
        'a definite rejection or a lost reply, before and at the attempt cap',
      should:
        'retry at the backoff, then fail, keeping an uncertain send unknown',
      actual: outcomes,
      expected: [
        { kind: 'retry', errorCode: 'delivery', nextAttemptAt: at(1) },
        { kind: 'retry', errorCode: 'delivery-unknown', nextAttemptAt: at(3) },
        { kind: 'failed', errorCode: 'delivery' },
        { kind: 'failed', errorCode: 'delivery-unknown' },
      ],
    });
  });

  test('a job whose read fails counts as a failed attempt', async () => {
    const { delivery, sent, settled, failures } = scripted({
      delivery: async () => {
        throw new Error('read failed');
      },
      attempts: 2,
    });
    const count = await delivery.run(1);
    assert({
      given: 'a send-time read that throws',
      should: 'report it, send nothing and schedule a retry',
      actual: {
        count,
        sent: sent.length,
        reported: failures.length,
        outcome: settled[0]?.outcome.kind,
      },
      expected: { count: 1, sent: 0, reported: 1, outcome: 'retry' },
    });
  });

  test('the daily ceiling withholds the lowest-value moments first', async () => {
    const outcome = async (delivery: Delivery, sentToday: number) => {
      const run = scripted({ delivery, sentToday });
      await run.delivery.run(1);
      return run.sent.length === 1 ? 'sent' : run.settled[0]?.outcome;
    };
    const withheld = { kind: 'cancelled', errorCode: 'daily-ceiling' };
    assert({
      given: 'a member sent three, four, five or six away mails in 24 hours',
      should:
        'withhold the trial offer from three, a result from four, and an invitation only at the ceiling of six',
      actual: [
        await outcome(trialUsed, 2),
        await outcome(trialUsed, 3),
        await outcome(decision(false), 3),
        await outcome(decision(false), 4),
        await outcome(invitation, 5),
        await outcome(invitation, 6),
      ],
      expected: ['sent', withheld, 'sent', withheld, 'sent', withheld],
    });
  });

  test('the ceiling is asked about the member’s last 24 hours, not counting this job', async () => {
    const run = scripted({ delivery: invitation });
    await run.delivery.run(1);
    assert({
      given: 'a due invitation email',
      should:
        'count the member’s sent and held away mail since a day ago, except this batch’s own jobs',
      actual: run.asked,
      expected: [
        {
          userId: 'judgeuser000000000000001',
          since: '2026-11-09T12:00:00.000Z',
          except: ['job-1'],
        },
      ],
    });
  });

  test('a place another worker holds makes the email wait, not lose its turn', async () => {
    const run = scripted({
      delivery: invitation,
      sentToday: 5,
      heldElsewhere: 1,
    });
    const count = await run.delivery.run(1);
    assert({
      given:
        'a member sent five away mails today while another worker holds a sixth',
      should: 'send nothing and wait a minute for that send to settle',
      actual: {
        count,
        sent: run.sent.length,
        settled: run.settled,
        postponed: run.postponed,
      },
      expected: {
        count: 1,
        sent: 0,
        settled: [],
        postponed: [
          { id: 'job-1', token: 'tok', until: '2026-11-10T12:01:00.000Z' },
        ],
      },
    });
  });

  test('a trial-used email offers Premium only while the offer stands', async () => {
    const stands = scripted({ delivery: trialUsed, offerStands: true });
    await stands.delivery.run(1);
    const bought = scripted({ delivery: trialUsed, offerStands: false });
    await bought.delivery.run(1);
    assert({
      given:
        'a trial-used email for a member still on the free tier, then for one who bought Premium',
      should:
        'send the offer on sale with a button to Premium, then cancel it unsent',
      actual: {
        subject: stands.sent[0]?.subject,
        premium: stands.sent[0]?.text.includes(
          'https://daisy.example.com/premium',
        ),
        bought: [bought.sent.length, bought.settled[0]?.outcome],
      },
      expected: {
        subject: `You’ve used your free Round analysis: Premium is ${premiumOfferPrice}`,
        premium: true,
        bought: [0, { kind: 'cancelled', errorCode: 'not-owed' }],
      },
    });
  });

  test('a result email says when it is the member’s analysis that is ready', async () => {
    const subjects = [];
    for (const analysis of [false, true]) {
      const run = scripted({ delivery: decision(analysis) });
      await run.delivery.run(1);
      subjects.push(run.sent[0]?.subject);
    }
    assert({
      given: 'a decision released, then the same Round’s analysis published',
      should: 'name the decision, then the analysis, both opening the Round',
      actual: subjects,
      expected: [
        'The decision is in: your Round with @maya',
        'Your Round analysis is ready: your Round with @maya',
      ],
    });
  });
});
