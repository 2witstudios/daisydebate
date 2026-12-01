import type { EmailedNotificationKind } from '@daisy/protocol/notifications';
import { awayMailCeiling } from './away-mail';

/**
 * How the privacy policy names each emailed moment (LAUNCH-11). A record
 * over every emailed kind, so a new one does not compile until the policy
 * says it, and the register test holds the policy to these words.
 */
export const emailedMomentWords: Readonly<
  Record<EmailedNotificationKind, string>
> = {
  room_invitation: 'an invitation to a room',
  tournament_room_ready: 'your tournament room being ready',
  round_decision_released: 'a decision or your Round analysis being ready',
  tournament_results_released: 'your tournament results',
  tournament_entry_answered: 'a host’s answer to your tournament entry',
  tournament_judge_invited: 'an invitation to judge a tournament',
  friend_request_received: 'a friend request',
  dm_request: 'a message request',
  member_invitation_accepted: 'someone joining from your invitation',
  premium_trial_used:
    'and, if you are 18 or older, the Premium offer once your free trial is used',
};

/** Messaging's own away email, named beside the notification moments. */
export const unreadMessagesWords = 'unread messages';

/** Spelled counts, for a ceiling the policy states in words. */
const countWords: Readonly<Record<number, string>> = {
  3: 'three',
  4: 'four',
  5: 'five',
  6: 'six',
  7: 'seven',
  8: 'eight',
  9: 'nine',
  10: 'ten',
};

/** "no more than six…": the daily ceiling as the policy spells it. */
export const awayMailCeilingWords = `no more than ${countWords[awayMailCeiling.mails] ?? String(awayMailCeiling.mails)} of these emails in any 24 hours`;

const { premium_trial_used: offer, ...moments } = emailedMomentWords;

/** The policy's paragraph on the email Daisy sends a member who is away. */
export const awayMailNotice = `When you are away from Daisy, we email you about the moments that need you: ${[...Object.values(moments), unreadMessagesWords].join(', ')}, ${offer}. Each email is about one thing, names other members only by username, never carries a message or a result, and opens that thing in Daisy. We send none while you have Daisy open, and ${awayMailCeilingWords}. In Settings you can turn each kind off, and every email has a link that stops them all. A member under 18 is never emailed an offer.`;
