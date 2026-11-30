import { defaultNotificationChoices } from '@daisy/protocol/notifications';
import { PREFERENCES_BODY_BYTES } from './handlers';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { choicesFromForm, chosen } from './preference-form';

setupRitewayBun();

test('choicesFromForm', () => {
  const form = new FormData();
  form.set('followed_debater_live.in_app', 'on');
  form.set('room_invitation.in_app', 'on');
  form.set('friend_request_received.email', 'on');
  assert({
    given: 'a form with three boxes checked',
    should: 'turn those on and every other channel off',
    actual: choicesFromForm(form),
    expected: {
      judge_assigned: { in_app: false },
      judge_replaced: { in_app: false },
      judge_unassigned: { in_app: false },
      tournament_draw_changed: { in_app: false },
      tournament_room_ready: { in_app: false, email: false },
      tournament_results_released: { in_app: false, email: false },
      tournament_entry_answered: { in_app: false, email: false },
      tournament_judge_invited: { in_app: false, email: false },
      followed_debater_live: { in_app: true },
      recording_ready: { in_app: false },
      round_started: { in_app: false },
      round_decision_released: { in_app: false, email: false },
      room_invitation: { in_app: true, email: false },
      challenge_received: { in_app: false },
      challenge_accepted: { in_app: false },
      friend_request_received: { in_app: false, email: true },
      friend_request_accepted: { in_app: false },
      friend_guardian_approval: { in_app: false },
      dm_request: { in_app: false, email: false },
      member_invitation_accepted: { in_app: false, email: false },
      media_release_requested: { in_app: false },
      media_release_declined: { in_app: false },
      media_release_signed: { in_app: false },
      media_release_club_confirmed: { in_app: false },
      media_release_withdrawn: { in_app: false },
      media_release_club_asked: { in_app: false },
      premium_trial_used: { in_app: false, email: false },
    },
  });
});

test('chosen', () => {
  assert({
    given: 'the defaults',
    should: 'read a kind’s email as on',
    actual: chosen(defaultNotificationChoices, 'room_invitation', 'email'),
    expected: true,
  });
});

test('the preferences body bound follows the catalogue', () => {
  const allOff = choicesFromForm(new FormData());
  assert({
    given:
      'every kind and channel turned off, the longest body a form can send',
    should:
      'fit inside the route’s body bound, whatever kinds the catalogue adds',
    actual:
      new TextEncoder().encode(JSON.stringify({ version: 2, choices: allOff }))
        .length < PREFERENCES_BODY_BYTES,
    expected: true,
  });
});
