import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  memberInvitationAllowance,
  type InvitationRefusal,
} from '@daisy/protocol/member-invitation';
import {
  inviteAnswerOf,
  inviteCommandOf,
  invitationRefusalWords,
  invitationStatusWords,
} from './invite-form';

setupRitewayBun();

const formOf = (entries: Record<string, string>) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
};
const roomId = 'r'.repeat(24);

describe('inviteCommandOf', () => {
  test('the pressed button names the channel', () => {
    assert({
      given:
        'an email press with an address, a link press, and a press from a Room',
      should:
        'name an email command, a link command, and the Room and seat kind',
      actual: [
        inviteCommandOf(
          formOf({ channel: 'email', email: ' Friend@Example.Test ' }),
        ),
        inviteCommandOf(formOf({ channel: 'link', email: 'ignored@x.test' })),
        inviteCommandOf(formOf({ channel: 'link', roomId, seat: 'judge' })),
      ],
      expected: [
        { channel: 'email', email: 'friend@example.test', room: null },
        { channel: 'link', room: null },
        { channel: 'link', room: { roomId, seat: 'judge' } },
      ],
    });
  });

  test('an email press without a usable address sends nothing', () => {
    assert({
      given:
        'an empty address, a malformed one, and a moderator seat from a Room',
      should: 'name no command',
      actual: [
        inviteCommandOf(formOf({ channel: 'email', email: '' })),
        inviteCommandOf(formOf({ channel: 'email', email: 'nope' })),
        inviteCommandOf(formOf({ channel: 'link', roomId, seat: 'moderator' })),
      ],
      expected: [null, null, null],
    });
  });
});

describe('inviteAnswerOf', () => {
  const form = formOf({ channel: 'email', email: 'friend@example.test' });
  test('each answer as the form shows it', () => {
    assert({
      given:
        'an email sent, a link created, a refusal and an unreadable answer',
      should:
        'say where it went, make the link absolute to copy, word the refusal keeping the address and seat, and never call a lost answer a failure',
      actual: [
        inviteAnswerOf(
          { version: 1, kind: 'created', invitationId: 'i', linkPath: null },
          form,
          'https://daisy.test',
        ).kind,
        inviteAnswerOf(
          { version: 1, kind: 'created', linkPath: '/invite/abc' },
          form,
          'https://daisy.test',
        ),
        inviteAnswerOf(
          { version: 1, refusal: 'own-address' },
          form,
          'https://daisy.test',
        ),
        inviteAnswerOf({ nonsense: true }, form, 'https://daisy.test').kind,
      ],
      expected: [
        'sent',
        {
          kind: 'link',
          link: 'https://daisy.test/invite/abc',
          notice:
            'Copy this link and send it to one person. It works once, for 14 days, and is shown only now.',
        },
        {
          kind: 'refused',
          notice: 'That is your own email address.',
          email: 'friend@example.test',
          seat: '',
        },
        'unacknowledged',
      ],
    });
  });
});

test('every refusal and status has its own words', () => {
  const refusals: readonly InvitationRefusal[] = [
    'not-admitted',
    'allowance-spent',
    'own-address',
    'email-needs-adult',
    'room-unavailable',
  ];
  assert({
    given: 'each refusal',
    should: 'word each differently, naming the allowance where it binds',
    actual: {
      distinct: new Set(refusals.map(invitationRefusalWords)).size,
      allowance: invitationRefusalWords('allowance-spent').includes(
        String(memberInvitationAllowance),
      ),
    },
    expected: { distinct: refusals.length, allowance: true },
  });
  assert({
    given:
      'an accepted invitation before and after its person debated, and an expired one',
    should: 'name who joined, that they debated, and that it expired',
    actual: [
      invitationStatusWords('accepted', 'kai', false),
      invitationStatusWords('accepted', 'kai', true),
      invitationStatusWords('expired', null, false),
    ],
    expected: ['@kai joined', '@kai joined and has debated', 'Expired'],
  });
});
