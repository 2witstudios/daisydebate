import type { NotificationEmailDelivery } from '@daisy/db/stores/notifications';
import {
  premiumOfferPrice,
  premiumPriceNote,
} from '../../billing/premium-price';
import { renderEmailLayout } from '../../mail/layout';
import { invitedTo, notificationWords } from '../notification-words';

/** The one notification an email is about: unread, standing and wanted. */
export type EmailedNotification = Extract<
  NotificationEmailDelivery,
  { kind: 'send' }
>['item'];

const FOOTER_NOTE =
  'You get this email because of your Daisy Debate account. Choose which emails Daisy sends in Settings, under Notifications. Daisy Debate never asks for a password by email.';

/** What one notification email says; its button opens `href`. */
type NotificationEmailWords = {
  readonly subject: string;
  readonly preheader: string;
  readonly eyebrow: string;
  readonly headline: string;
  readonly paragraph: string;
  readonly linkLabel: string;
  /** The moment's own screen: the inbox's destination for the row. */
  readonly href: string;
};

const named = (username: string | null, otherwise: string) =>
  username ? `@${username}` : otherwise;

/**
 * Each emailed moment's words (LAUNCH-11): a subject line that names the
 * moment and the people in it, and one button to the screen where the member
 * acts. Public usernames only, never an outcome, a score or a message
 * (WATCH-12); the destination is the inbox's own (`notificationWords`).
 */
export const notificationEmailWords = (
  item: EmailedNotification,
): NotificationEmailWords => {
  const { href } = notificationWords(item);
  switch (item.kind) {
    case 'room_invitation': {
      const host = named(item.host, 'A host');
      return {
        subject: `${host} invited you ${invitedTo(item.seat)} on Daisy`,
        preheader: 'Your seat is waiting. Open the Room to take it.',
        eyebrow: 'Room invitation',
        headline: `${host} invited you ${invitedTo(item.seat)}.`,
        paragraph:
          'Your seat is held for you in the Room. Take it before the debate starts.',
        linkLabel: 'Open the Room',
        href,
      };
    }
    case 'tournament_room_ready':
      return {
        subject: 'Your tournament Round is about to start',
        preheader: 'Your Room is ready. Join it now.',
        eyebrow: 'Tournament',
        headline: 'Your tournament Room is ready.',
        paragraph:
          'Your Round is about to start. Go to your Room so it can begin on time.',
        linkLabel: 'Go to the Room',
        href,
      };
    case 'round_decision_released': {
      const opponent = item.opponent ? ` with @${item.opponent}` : '';
      return item.analysis
        ? {
            subject: `Your Round analysis is ready: your Round${opponent}`,
            preheader: 'See what worked, and what to sharpen next time.',
            eyebrow: 'Round analysis',
            headline: 'Your Round analysis is ready.',
            paragraph: `The analysis of your Round${opponent} is waiting beside its decision.`,
            linkLabel: 'Read your analysis',
            href,
          }
        : {
            subject: `The decision is in: your Round${opponent}`,
            preheader: 'Open the Round to see how it was judged.',
            eyebrow: 'Decision',
            headline: `The decision is in for your Round${opponent}.`,
            paragraph: 'Open the Round to see the result.',
            linkLabel: 'See the decision',
            href,
          };
    }
    case 'tournament_results_released':
      return {
        subject: 'Your tournament results are out',
        preheader: 'See where you stand.',
        eyebrow: 'Tournament',
        headline: 'Your tournament results have been released.',
        paragraph: 'The standings are up. See where you finished.',
        linkLabel: 'See the standings',
        href,
      };
    case 'tournament_entry_answered':
      return {
        subject: 'The host answered your tournament entry',
        preheader: 'Open your entries to see where you stand.',
        eyebrow: 'Tournament entry',
        headline: 'The host answered your entry.',
        paragraph:
          'Open the tournament’s entries to see the answer and what comes next.',
        linkLabel: 'See your entry',
        href,
      };
    case 'tournament_judge_invited':
      return {
        subject: 'You’re invited to judge a tournament on Daisy',
        preheader: 'Accept or decline the invitation.',
        eyebrow: 'Invitation to judge',
        headline: 'You’re invited to judge a tournament.',
        paragraph:
          'Open the tournament to accept or decline. Accepting puts you in its judge pool.',
        linkLabel: 'Answer the invitation',
        href,
      };
    case 'friend_request_received': {
      const friend = named(item.friend, 'A member');
      return {
        subject: `${friend} wants to be friends on Daisy`,
        preheader: 'Accept it, and you can challenge each other to a debate.',
        eyebrow: 'Friend request',
        headline: `${friend} wants to be friends.`,
        paragraph: 'Friends on Daisy can challenge each other to a debate.',
        linkLabel: 'See the request',
        href,
      };
    }
    case 'member_invitation_accepted':
      return {
        subject: `@${item.member} joined Daisy from your invitation`,
        preheader: 'Challenge them to your first debate together.',
        eyebrow: 'Invitation accepted',
        headline: `@${item.member} is on Daisy.`,
        paragraph:
          'They joined from your invitation. Open their profile to challenge them to a debate.',
        linkLabel: 'Challenge them',
        href,
      };
    case 'dm_request': {
      // Messages lists the request first; a conversation's identifier never
      // reaches the mail provider.
      const from = named(item.from, 'A member');
      return {
        subject: `${from} sent you a message request`,
        preheader: 'Accept it to read their message.',
        eyebrow: 'Message request',
        headline: `${from} sent you a message request.`,
        paragraph:
          'Their message stays in Daisy until you accept or decline the request.',
        linkLabel: 'Open Messages',
        href: '/messages',
      };
    }
    case 'premium_trial_used': {
      const tried =
        item.trial === 'round_analysis'
          ? 'your free Round analysis'
          : 'your free AI-judged Round';
      return {
        subject: `You’ve used ${tried}: Premium is ${premiumOfferPrice}`,
        preheader:
          'Round analysis whenever you ask and the AI judge on every casual Round.',
        eyebrow: 'Premium',
        headline: `You’ve used ${tried}.`,
        paragraph: [
          `Premium is ${premiumOfferPrice}: Round analysis whenever you ask, the AI judge on every casual Round, recording and broadcast of your casual Rounds, and recording downloads.`,
          premiumPriceNote,
        ]
          .filter((part) => part !== null)
          .join(' '),
        linkLabel: 'See Premium',
        href,
      };
    }
  }
};

/**
 * One notification email (LAUNCH-11), through the shared Daisy layout: one
 * moment, one button to its own screen. The footer link stops notification
 * email; Settings chooses which kinds are sent.
 */
export function renderNotificationEmail(input: {
  readonly item: EmailedNotification;
  readonly appUrl: string;
  readonly unsubscribeUrl: string;
}) {
  const words = notificationEmailWords(input.item);
  return renderEmailLayout({
    subject: words.subject,
    preheader: words.preheader,
    eyebrow: words.eyebrow,
    headline: words.headline,
    paragraphs: [words.paragraph],
    linkLabel: words.linkLabel,
    url: new URL(words.href, input.appUrl).toString(),
    footerNote: FOOTER_NOTE,
    unsubscribe: {
      label: 'Stop notification emails',
      url: input.unsubscribeUrl,
    },
  });
}
