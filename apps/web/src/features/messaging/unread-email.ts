import type {
  MessagingStore,
  MessagingUnreadEmailDelivery,
} from '@daisy/db/stores/messaging';
import { renderEmailLayout } from '../mail/layout';
import type { EmailMessage } from '../mail/types';
import {
  createAwayMailDelivery,
  type AwayMailSpent,
} from '../notifications/email/away-mail';

type Store = Pick<
  MessagingStore,
  | 'claimMessagingUnreadEmails'
  | 'readMessagingUnreadEmailDelivery'
  | 'settleMessagingUnreadEmail'
  | 'postponeMessagingUnreadEmail'
>;
type Sendable = Extract<MessagingUnreadEmailDelivery, { kind: 'send' }>;

const FOOTER_NOTE =
  'You get this email because of your Daisy Debate account. Daisy Debate never asks for a password by email.';

/**
 * Messaging's unread-messages email (ADR 0144): one email for every unread
 * conversation, never one per message, and nothing about who wrote or what.
 * Its one link opens Messages, where the waiting conversations are first;
 * no conversation's identifier reaches the mail provider.
 */
function renderUnreadMessagesEmail(input: {
  readonly delivery: Sendable;
  readonly appUrl: string;
  readonly unsubscribeUrl: string;
}) {
  const many = input.delivery.conversations > 1;
  const headline = many
    ? `${input.delivery.conversations} conversations have messages for you.`
    : 'A conversation has a message for you.';
  return renderEmailLayout({
    subject: many
      ? `You have unread messages in ${input.delivery.conversations} conversations on Daisy`
      : 'You have an unread message on Daisy',
    preheader: 'Open Messages on Daisy to read them.',
    eyebrow: 'Messages',
    headline,
    paragraphs: [
      many
        ? 'They are waiting in your Daisy Messages, unread.'
        : 'It is waiting in your Daisy Messages, unread.',
    ],
    linkLabel: 'Open Messages',
    url: new URL('/messages', input.appUrl).toString(),
    footerNote: FOOTER_NOTE,
    unsubscribe: {
      label: 'Stop notification emails',
      url: input.unsubscribeUrl,
    },
  });
}

/**
 * Sends the unread-messages emails that are due (ADR 0144), through the one
 * away-mail loop notification emails use: a social moment under the daily
 * ceiling (LAUNCH-11).
 */
export function createUnreadMessagesEmailDelivery(input: {
  readonly store: Store;
  readonly deliver: (message: EmailMessage) => Promise<'sent' | 'suppressed'>;
  /** Whether the member is in Daisy now; unknown should be false. */
  readonly isOnline: (actorId: string) => Promise<boolean>;
  readonly appUrl: string;
  readonly unsubscribeSubkey: string;
  readonly nextToken: () => string;
  readonly now: () => string;
  readonly failed: (error: unknown) => void;
  /** The member's away mail sent and held elsewhere, for the ceiling. */
  readonly spentSince: (spent: {
    readonly userId: string;
    readonly since: string;
    readonly except: readonly string[];
  }) => Promise<AwayMailSpent>;
}) {
  const { store, ...edges } = input;
  return createAwayMailDelivery({
    ...edges,
    claim: (claim) => store.claimMessagingUnreadEmails(claim),
    read: (id) => store.readMessagingUnreadEmailDelivery(id),
    value: () => 'social',
    render: (delivery, unsubscribeUrl) =>
      renderUnreadMessagesEmail({
        delivery,
        appUrl: input.appUrl,
        unsubscribeUrl,
      }),
    settle: (held) => store.settleMessagingUnreadEmail(held),
    postpone: (held) => store.postponeMessagingUnreadEmail(held),
  });
}
