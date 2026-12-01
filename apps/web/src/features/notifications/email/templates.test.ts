import { emailedNotificationKinds } from '@daisy/protocol/notifications';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { premiumOfferPrice } from '../../billing/premium-price';
import { notificationWords } from '../notification-words';
import {
  notificationEmailWords,
  renderNotificationEmail,
  type EmailedNotification,
} from './templates';

setupRitewayBun();

const AT = '2026-11-30T12:00:00.000Z';
const base = { id: 'n1', readAt: null, surfacedAt: AT } as const;
const tournament = {
  handle: 'state-open',
  eventId: 'event-1',
  tabRoundId: 'tab-round-1',
  roomId: 'room-9',
} as const;

/** One example row of every emailed kind, in catalogue order. */
const examples: readonly EmailedNotification[] = [
  {
    ...base,
    kind: 'round_decision_released',
    roundId: 'round-1',
    opponent: 'maya',
    analysis: false,
  },
  {
    ...base,
    kind: 'room_invitation',
    roomId: 'room-1',
    seat: 'side',
    host: 'coach',
  },
  { ...base, kind: 'friend_request_received', friend: 'sam' },
  { ...base, kind: 'dm_request', channelId: 'dm-1', from: 'lee' },
  { ...base, kind: 'member_invitation_accepted', member: 'kai' },
  { ...base, ...tournament, kind: 'tournament_room_ready' },
  { ...base, ...tournament, kind: 'tournament_results_released' },
  { ...base, kind: 'tournament_entry_answered', handle: 'spring-open' },
  { ...base, kind: 'tournament_judge_invited', handle: 'spring-open' },
  {
    ...base,
    kind: 'premium_trial_used',
    roundId: 'round-1',
    trial: 'casual_ai_judge',
  },
];

test('every emailed kind has its own email', () => {
  assert({
    given: 'one example of each emailed kind in the catalogue',
    should: 'cover every emailed kind, in catalogue order',
    actual: examples.map((item) => item.kind),
    expected: emailedNotificationKinds,
  });
  assert({
    given: 'each emailed moment',
    should:
      'open the inbox’s own destination for it, except a message request, which opens Messages',
    actual: examples.map((item) => notificationEmailWords(item).href),
    expected: examples.map((item) =>
      item.kind === 'dm_request' ? '/messages' : notificationWords(item).href,
    ),
  });
  assert({
    given: 'each emailed moment',
    should: 'name it in its subject line',
    actual: examples.map((item) => notificationEmailWords(item).subject),
    expected: [
      'The decision is in: your Round with @maya',
      '@coach invited you to debate on Daisy',
      '@sam wants to be friends on Daisy',
      '@lee sent you a message request',
      '@kai joined Daisy from your invitation',
      'Your tournament Round is about to start',
      'Your tournament results are out',
      'The host answered your tournament entry',
      'You’re invited to judge a tournament on Daisy',
      `You’ve used your free AI-judged Round: Premium is ${premiumOfferPrice}`,
    ],
  });
});

test('a Tab intake email', () => {
  const [entry, invitation] = examples
    .filter(
      (item) =>
        item.kind === 'tournament_entry_answered' ||
        item.kind === 'tournament_judge_invited',
    )
    .map((item) => notificationEmailWords(item));
  assert({
    given: 'an answered entry and an invitation to judge (INTAKE-8, 9)',
    should: 'open the tournament’s entries, and the tournament',
    actual: [entry?.href, invitation?.href],
    expected: ['/tournaments/spring-open/entries', '/tournaments/spring-open'],
  });
  assert({
    given: 'an answered entry',
    should: 'never say which answer the host gave',
    actual: /accept|declin/i.test(
      `${entry?.subject} ${entry?.headline} ${entry?.paragraph}`,
    ),
    expected: false,
  });
});

test('a rendered email has one button to its moment and the unsubscribe', () => {
  const rendered = renderNotificationEmail({
    item: examples[1]!,
    appUrl: 'https://daisy.example.com',
    unsubscribeUrl: 'https://daisy.example.com/unsubscribe?t=x',
  });
  assert({
    given: 'a Room invitation email',
    should:
      'link the Room, say how to stop notification emails, and never link the inbox',
    actual: [
      rendered.text.includes('https://daisy.example.com/rooms/room-1'),
      rendered.text.includes('https://daisy.example.com/unsubscribe?t=x'),
      rendered.text.includes('https://daisy.example.com/notifications'),
    ],
    expected: [true, true, false],
  });
});

test('the inbox says what came back and what the trial was', () => {
  assert({
    given:
      'a decision row brought back by its analysis, and trial-used rows for each trial',
    should:
      'say the analysis is ready, and name the trial used, linking Premium',
    actual: [
      notificationWords({
        ...examples[0]!,
        analysis: true,
      } as EmailedNotification),
      notificationWords({
        ...base,
        kind: 'premium_trial_used',
        roundId: 'round-1',
        trial: 'round_analysis',
      }),
    ],
    expected: [
      {
        text: 'Your Round analysis is ready for your Round with @maya.',
        href: '/rounds/round-1',
      },
      {
        text: 'You’ve used your free Round analysis. Premium gives you one whenever you ask.',
        href: '/premium',
      },
    ],
  });
});
