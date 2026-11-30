import type { InboxRow } from '@daisy/db/stores/notifications';
import type { CompetitionType } from '@daisy/protocol/round';
import type { RatingStyle } from '@daisy/protocol/primitives';
import type { SeatKind } from '@daisy/protocol/seats';
import { styleLabels } from '../ratings/ladder-labels';

/** What one notification is about, with only the facts its words need. */
export type NotificationSubject = InboxRow extends infer Row
  ? Row extends unknown
    ? Omit<Row, 'id' | 'readAt' | 'surfacedAt'>
    : never
  : never;

/** "to judge", "to moderate" or "to debate": what the invitation asks of the member. */
export const invitedTo = (seat: SeatKind): string => {
  switch (seat) {
    case 'judge':
      return 'to judge';
    case 'moderator':
      return 'to moderate';
    case 'side':
    case 'speaker':
      return 'to debate';
  }
};

/**
 * "a casual Freestyle debate", "a ranked Freestyle debate": the challenge's
 * format, never a division (ADR 0162).
 */
export const challengeWhat = (mode: CompetitionType, format: RatingStyle) =>
  `a ${mode} ${styleLabels[format]} debate`;

/**
 * The words and the destination, from the kind and the names read now, so a
 * row can carry no outcome: there is nowhere in it for one (WATCH-12).
 */
export const notificationWords = (
  subject: NotificationSubject,
): { readonly text: string; readonly href: string } => {
  switch (subject.kind) {
    case 'judge_assigned':
      return {
        text: 'You have been assigned to judge.',
        href: `/tournaments/${subject.handle}/events/${subject.eventId}/rounds/${subject.tabRoundId}`,
      };
    case 'judge_replaced':
      return {
        text: 'Your judging assignment has been replaced.',
        href: `/tournaments/${subject.handle}`,
      };
    case 'judge_unassigned':
      return {
        text: 'You have been unassigned from judging.',
        href: `/tournaments/${subject.handle}`,
      };
    case 'tournament_draw_changed':
      return {
        text: 'Your tournament draw has changed.',
        href: `/tournaments/${subject.handle}/events/${subject.eventId}/rounds/${subject.tabRoundId}`,
      };
    case 'tournament_room_ready':
      return {
        text: 'Your tournament Room is ready.',
        href: `/rooms/${subject.roomId}`,
      };
    case 'tournament_results_released':
      return {
        text: 'Your tournament results have been released.',
        href: `/tournaments/${subject.handle}/standings?event=${subject.eventId}`,
      };
    case 'tournament_entry_answered':
      // Which answer is the entries page's to say, never the notice's.
      return {
        text: 'The host answered your tournament entry.',
        href: `/tournaments/${subject.handle}/entries`,
      };
    case 'tournament_judge_invited':
      // The tournament page shows the invitation even where nothing else
      // there is readable to them yet (INTAKE-6).
      return {
        text: 'You have been invited to judge a tournament.',
        href: `/tournaments/${subject.handle}`,
      };
    case 'followed_debater_live':
      return {
        text: `${subject.debater ? `@${subject.debater}` : 'A debater you follow'} is on air.`,
        href: `/watch/${subject.roundId}`,
      };
    case 'recording_ready':
      return {
        text: 'A recording is ready to watch.',
        href: `/recordings/${subject.roundId}`,
      };
    case 'round_started':
      return {
        text: 'Your Round has started.',
        href: `/rounds/${subject.roundId}`,
      };
    case 'round_decision_released':
      // Brought back by the member's own analysis, it says so (LAUNCH-11).
      return {
        text: subject.analysis
          ? `Your Round analysis is ready for your Round${withOpponent(subject.opponent)}.`
          : `The decision is in for your Round${withOpponent(subject.opponent)}.`,
        href: `/rounds/${subject.roundId}`,
      };
    case 'premium_trial_used':
      // What the trial was, and what Premium adds: never a price, which the
      // Premium page reads from the offer on sale (ADR 0941).
      return {
        text:
          subject.trial === 'round_analysis'
            ? 'You’ve used your free Round analysis. Premium gives you one whenever you ask.'
            : 'You’ve used your free AI-judged Round. Premium brings the AI judge to every casual Round.',
        href: '/premium',
      };
    case 'room_invitation':
      return {
        text: `${subject.host ? `@${subject.host}` : 'A host'} invited you ${invitedTo(subject.seat)}.`,
        href: `/rooms/${subject.roomId}`,
      };
    case 'challenge_received':
      return {
        text: `${subject.challenger ? `@${subject.challenger}` : 'A member'} challenged you to ${challengeWhat(subject.mode, subject.format)}.`,
        href: '/friends',
      };
    case 'challenge_accepted':
      return {
        text: `${subject.opponent ? `@${subject.opponent}` : 'A member'} accepted your challenge. Your room is ready.`,
        href: `/rooms/${subject.roomId}`,
      };
    case 'friend_request_received':
      return {
        text: `${subject.friend ? `@${subject.friend}` : 'A member'} wants to be friends.`,
        href: '/friends',
      };
    case 'friend_request_accepted':
      return {
        text: `${subject.friend ? `@${subject.friend}` : 'A member'} accepted your friend request.`,
        href: '/friends',
      };
    case 'friend_guardian_approval':
      return {
        text: 'A friend request is waiting for your approval.',
        href: '/settings/parental-controls#waiting-for-you',
      };
    case 'member_invitation_accepted':
      // Their profile is where the inviter challenges them to a first Round.
      return {
        text: `@${subject.member} joined Daisy from your invitation.`,
        href: `/profile/${encodeURIComponent(subject.member)}`,
      };
    case 'dm_request':
      return {
        text: `${subject.from ? `@${subject.from}` : 'A member'} sent you a message request.`,
        href: `/messages/requests/${subject.channelId}`,
      };
    case 'media_release_requested':
      return {
        text: `Your release request to ${subject.recipient} is waiting. It stops working on ${releaseDay(subject.expiresAt)}.`,
        href: mediaReleaseSettings,
      };
    case 'media_release_declined':
      return {
        text: 'Your parent or guardian declined your media release. Nobody may clip, download or reuse your Rounds.',
        href: mediaReleaseSettings,
      };
    case 'media_release_signed':
      return {
        text: 'Your parent signed your media release. Daisy and others may clip, download and reuse your Rounds once everyone debating in them has a release too.',
        href: mediaReleaseSettings,
      };
    case 'media_release_club_confirmed':
      return {
        text: 'Your club confirmed a media release for you.',
        href: mediaReleaseSettings,
      };
    case 'media_release_withdrawn':
      return subject.own
        ? {
            text: 'Your media release was withdrawn. Nobody may clip, download or reuse your Rounds now.',
            href: mediaReleaseSettings,
          }
        : {
            text: `${subject.minor ? `@${subject.minor}` : 'A student'}’s media release was withdrawn. Nobody may clip, download or reuse their Rounds now.`,
            href: subject.minor
              ? `/profile/${subject.minor}`
              : '/notifications',
          };
    case 'media_release_club_asked':
      return {
        text: `${subject.student ? `@${subject.student}` : 'A student'} asked your club to confirm their media release.`,
        href: `/clubs/${subject.clubHandle}/releases`,
      };
  }
};

const mediaReleaseSettings = '/settings#media-release';

/** " with @maya", or nothing once the other member's account is gone. */
const withOpponent = (opponent: string | null): string =>
  opponent ? ` with @${opponent}` : '';

/** "29 Nov": the day a release request stops working, in UTC. */
const releaseDay = (at: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(at));
