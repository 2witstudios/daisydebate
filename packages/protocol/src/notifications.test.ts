import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  defaultNotificationChoices,
  emailedNotificationKinds,
  emailWaitOf,
  kindsAbout,
  notificationChoicePairs,
  notificationKinds,
  notificationPreferencesSchema,
  tournamentNotificationKinds,
  type NotificationKindSpec,
} from './notifications';

setupRitewayBun();

test('notification kinds', () => {
  assert({
    given: 'the accepted kinds (WATCH-12, ADR 0124, ADR 0144)',
    should:
      'name Watch’s two released events, a Round starting and its decision, a Room invitation, a challenge and its acceptance, a friend request and its acceptance, and Tab’s tournament changes',
    actual: notificationKinds,
    expected: [
      'followed_debater_live',
      'recording_ready',
      'round_started',
      'round_decision_released',
      'room_invitation',
      'challenge_received',
      'challenge_accepted',
      'friend_request_received',
      'friend_request_accepted',
      'friend_guardian_approval',
      'dm_request',
      'member_invitation_accepted',
      'judge_assigned',
      'judge_replaced',
      'judge_unassigned',
      'tournament_draw_changed',
      'tournament_room_ready',
      'tournament_results_released',
      'tournament_entry_answered',
      'tournament_judge_invited',
      'media_release_requested',
      'media_release_declined',
      'media_release_signed',
      'media_release_club_confirmed',
      'media_release_withdrawn',
      'media_release_club_asked',
      'premium_trial_used',
    ],
  });
});

test('choice pairs', () => {
  assert({
    given: 'the channels each kind is sent on',
    should: 'offer email only for the kinds sent by email',
    actual: notificationChoicePairs.map(
      ({ kind, channel }) => `${kind}.${channel}`,
    ),
    expected: [
      'followed_debater_live.in_app',
      'recording_ready.in_app',
      'round_started.in_app',
      'round_decision_released.in_app',
      'round_decision_released.email',
      'room_invitation.in_app',
      'room_invitation.email',
      'challenge_received.in_app',
      'challenge_accepted.in_app',
      'friend_request_received.in_app',
      'friend_request_received.email',
      'friend_request_accepted.in_app',
      'friend_guardian_approval.in_app',
      'dm_request.in_app',
      'dm_request.email',
      'member_invitation_accepted.in_app',
      'member_invitation_accepted.email',
      'judge_assigned.in_app',
      'judge_replaced.in_app',
      'judge_unassigned.in_app',
      'tournament_draw_changed.in_app',
      'tournament_room_ready.in_app',
      'tournament_room_ready.email',
      'tournament_results_released.in_app',
      'tournament_results_released.email',
      'tournament_entry_answered.in_app',
      'tournament_entry_answered.email',
      'tournament_judge_invited.in_app',
      'tournament_judge_invited.email',
      'media_release_requested.in_app',
      'media_release_declined.in_app',
      'media_release_signed.in_app',
      'media_release_club_confirmed.in_app',
      'media_release_withdrawn.in_app',
      'media_release_club_asked.in_app',
      'premium_trial_used.in_app',
      'premium_trial_used.email',
    ],
  });
});

test('preferences schema', () => {
  assert({
    given: 'every choice',
    should: 'parse',
    actual: notificationPreferencesSchema.safeParse({
      version: 2,
      choices: defaultNotificationChoices,
    }).success,
    expected: true,
  });
  assert({
    given: 'a version 1 body, one in-app switch per kind',
    should: 'refuse it: version 2 changed the shape',
    actual: notificationPreferencesSchema.safeParse({
      version: 1,
      followed_debater_live: true,
      recording_ready: true,
    }).success,
    expected: false,
  });
  assert({
    given: 'an email switch for a kind never emailed',
    should: 'refuse it',
    actual: notificationPreferencesSchema.safeParse({
      version: 2,
      choices: {
        ...defaultNotificationChoices,
        recording_ready: { in_app: true, email: false },
      },
    }).success,
    expected: false,
  });
});

test('catalogue', () => {
  assert({
    given: 'the catalogue',
    should: 'derive the emailed kinds from each entry',
    actual: emailedNotificationKinds,
    expected: [
      'round_decision_released',
      'room_invitation',
      'friend_request_received',
      'dm_request',
      'member_invitation_accepted',
      'tournament_room_ready',
      'tournament_results_released',
      'tournament_entry_answered',
      'tournament_judge_invited',
      'premium_trial_used',
    ],
  });
  assert({
    given: 'each emailed kind (LAUNCH-11)',
    should:
      'send an invitation and a ready Room at once, the trial offer the next day, and the rest after a quiet wait',
    actual: emailedNotificationKinds.map((kind) => [kind, emailWaitOf(kind)]),
    expected: [
      ['round_decision_released', 'quiet'],
      ['room_invitation', 'at-once'],
      ['friend_request_received', 'quiet'],
      ['dm_request', 'quiet'],
      ['member_invitation_accepted', 'quiet'],
      ['tournament_room_ready', 'at-once'],
      ['tournament_results_released', 'quiet'],
      ['tournament_entry_answered', 'quiet'],
      ['tournament_judge_invited', 'quiet'],
      ['premium_trial_used', 'next-day'],
    ],
  });
  assert({
    given: 'a subject',
    should: 'name the kinds about it, in catalogue order',
    actual: [
      kindsAbout('round'),
      kindsAbout('challenge'),
      kindsAbout('friendship'),
      kindsAbout('fixture'),
      kindsAbout('tournament_entry'),
      kindsAbout('tournament_judge'),
      kindsAbout('media_release_request'),
      kindsAbout('media_release'),
      kindsAbout('media_release_club_ask'),
      kindsAbout('dm_request'),
      kindsAbout('member_invitation'),
    ],
    expected: [
      [
        'followed_debater_live',
        'recording_ready',
        'round_started',
        'round_decision_released',
        'premium_trial_used',
      ],
      ['challenge_received', 'challenge_accepted'],
      [
        'friend_request_received',
        'friend_request_accepted',
        'friend_guardian_approval',
      ],
      [
        'judge_assigned',
        'judge_replaced',
        'judge_unassigned',
        'tournament_draw_changed',
        'tournament_room_ready',
        'tournament_results_released',
      ],
      ['tournament_entry_answered'],
      ['tournament_judge_invited'],
      ['media_release_requested', 'media_release_declined'],
      [
        'media_release_signed',
        'media_release_club_confirmed',
        'media_release_withdrawn',
      ],
      ['media_release_club_asked'],
      ['dm_request'],
      ['member_invitation_accepted'],
    ],
  });
});

test('Tab kinds', () => {
  assert({
    given: 'the subjects Tab owns behind its lobby row security',
    should:
      'name every kind about a fixture, an entry or a judge invitation, and no other',
    actual: tournamentNotificationKinds,
    expected: [
      'judge_assigned',
      'judge_replaced',
      'judge_unassigned',
      'tournament_draw_changed',
      'tournament_room_ready',
      'tournament_results_released',
      'tournament_entry_answered',
      'tournament_judge_invited',
    ],
  });
});

test('an urgent kind cannot be emailed', () => {
  // An urgent kind would reach the inbox after its moment; the type refuses it.
  const urgentEmailed = {
    subject: 'challenge',
    urgency: 'urgent',
    // @ts-expect-error an urgent kind has no email policy
    email: { wait: 'at-once' },
  } satisfies NotificationKindSpec;
  assert({
    given: 'an urgent entry written with an email policy',
    should: 'fail to type-check (the line above carries the expected error)',
    actual: urgentEmailed.urgency,
    expected: 'urgent',
  });
});
