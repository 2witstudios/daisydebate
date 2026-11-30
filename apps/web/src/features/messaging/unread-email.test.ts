import { assert, setupRitewayBun, test } from 'riteway/bun';
import type { EmailMessage } from '../mail/types';
import { createUnreadMessagesEmailDelivery } from './unread-email';

setupRitewayBun();

const NOW = '2026-11-16T12:00:00.000Z';

const run = async (online: boolean, sentToday = 0) => {
  const sent: EmailMessage[] = [];
  const settled: unknown[] = [];
  const postponed: unknown[] = [];
  await createUnreadMessagesEmailDelivery({
    store: {
      claimMessagingUnreadEmails: async () => [
        { id: 'job-1', attempts: 1, token: 'tok' },
      ],
      readMessagingUnreadEmailDelivery: async () => ({
        kind: 'send',
        to: 'member@daisy.invalid',
        userId: 'memberuser00000000000001',
        actorId: 'memberactor0000000000001',
        conversations: 2,
      }),
      settleMessagingUnreadEmail: async (input) => {
        settled.push(input.outcome);
        return true;
      },
      postponeMessagingUnreadEmail: async (input) => {
        postponed.push(input.until);
        return true;
      },
    },
    deliver: async (message) => {
      sent.push(message);
      return 'sent';
    },
    isOnline: async () => online,
    appUrl: 'https://daisy.example.com',
    unsubscribeSubkey: 'a'.repeat(64),
    nextToken: () => 'tok',
    now: () => NOW,
    failed: () => {},
    spentSince: async () => ({ sent: sentToday, held: 0 }),
  }).run(1);
  return { sent, settled, postponed };
};

test('the unread-messages email', async () => {
  const away = await run(false);
  const here = await run(true);
  assert({
    given: 'two waiting conversations, the member away, then in Daisy',
    should:
      'send only the count and a link to Messages, then wait 15 minutes instead',
    actual: {
      subject: away.sent[0]?.subject,
      messages: away.sent[0]?.text.includes(
        'https://daisy.example.com/messages',
      ),
      settled: away.settled,
      here: { sent: here.sent.length, postponed: here.postponed },
    },
    expected: {
      subject: 'You have unread messages in 2 conversations on Daisy',
      messages: true,
      settled: [{ kind: 'sent' }],
      here: { sent: 0, postponed: ['2026-11-16T12:15:00.000Z'] },
    },
  });
});

test('the unread-messages email under the daily ceiling', async () => {
  const [four, five] = [await run(false, 4), await run(false, 5)];
  assert({
    given: 'a member sent four, then five, away mails in 24 hours',
    should:
      'send the unread-messages email after four, and withhold it after five, keeping the last place for a seat',
    actual: [four.sent.length, five.sent.length, five.settled],
    expected: [1, 0, [{ kind: 'cancelled', errorCode: 'daily-ceiling' }]],
  });
});
