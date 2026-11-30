import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  arrivalOf,
  decideInvitationAcceptance,
  decideMemberInvitation,
  holdsAllowancePlace,
  memberInvitationAllowance,
  memberInvitationCommandSchema,
  memberInvitationStatus,
  placesLeft,
} from './member-invitation';

setupRitewayBun();

const at = '2026-12-01T12:00:00.000Z';
const later = '2026-12-10T12:00:00.000Z';
const before = '2026-11-30T12:00:00.000Z';

describe('member invitation status and allowance (DEC-559)', () => {
  test('a pending invitation past its time reads as expired', () => {
    assert({
      given:
        'a pending invitation, before and after its expiry, and a withdrawn one',
      should: 'read pending, then expired, and keep a stored end as stored',
      actual: [
        memberInvitationStatus({ state: 'pending', expiresAt: later }, at),
        memberInvitationStatus({ state: 'pending', expiresAt: before }, at),
        memberInvitationStatus({ state: 'withdrawn', expiresAt: later }, at),
      ],
      expected: ['pending', 'expired', 'withdrawn'],
    });
  });

  test('a superseded invitation reads to its inviter exactly as a waiting one', () => {
    const times = [at, later];
    const view = (state: 'pending' | 'superseded') =>
      times.map((time) =>
        memberInvitationStatus(
          { state, expiresAt: '2026-12-05T00:00:00.000Z' },
          time,
        ),
      );
    assert({
      given:
        'a pending and a superseded invitation, before and after their expiry',
      should:
        'read the same, waiting then expired, so it never reveals that the address joined',
      actual: view('superseded'),
      expected: view('pending'),
    });
    assert({
      given: 'those reads',
      should: 'be waiting, then expired',
      actual: view('pending'),
      expected: ['pending', 'expired'],
    });
  });

  test('which invitations hold a place', () => {
    const base = { expiresAt: later, reachedFirstRound: false };
    assert({
      given:
        'an open pending, an expired pending, an accepted one before and after its person reaches a first Round, a withdrawn one, and a superseded one before and after its expiry',
      should:
        'hold a place only while pending and open, or accepted with no Round yet',
      actual: [
        holdsAllowancePlace({ ...base, state: 'pending' }, at),
        holdsAllowancePlace(
          { ...base, state: 'pending', expiresAt: before },
          at,
        ),
        holdsAllowancePlace({ ...base, state: 'accepted' }, at),
        holdsAllowancePlace(
          { ...base, state: 'accepted', reachedFirstRound: true },
          at,
        ),
        holdsAllowancePlace({ ...base, state: 'withdrawn' }, at),
        holdsAllowancePlace({ ...base, state: 'superseded' }, at),
        holdsAllowancePlace(
          { ...base, state: 'superseded', expiresAt: before },
          at,
        ),
      ],
      expected: [true, false, true, false, false, true, false],
    });
    assert({
      given: 'places held at zero, at the allowance and past it',
      should: 'leave the allowance, none, and never a negative count',
      actual: [
        placesLeft(0),
        placesLeft(memberInvitationAllowance),
        placesLeft(9),
      ],
      expected: [memberInvitationAllowance, 0, 0],
    });
  });
});

describe('decideMemberInvitation', () => {
  const email = memberInvitationCommandSchema.parse({
    channel: 'email',
    email: '  Friend@Example.Test ',
    room: null,
  });
  const link = memberInvitationCommandSchema.parse({
    channel: 'link',
    room: null,
  });
  const fromRoom = memberInvitationCommandSchema.parse({
    channel: 'link',
    room: { roomId: 'a'.repeat(24), seat: 'judge' },
  });
  const facts = {
    inviterAdmitted: true,
    inviterAdult: true,
    placesHeld: 0,
    inviterEmail: 'me@example.test',
    hostsRoom: null,
  };

  test('an admitted adult with places left invites by email or link', () => {
    assert({
      given: 'an admitted adult member with no places held',
      should: 'create an email invitation and a link invitation',
      actual: [
        decideMemberInvitation({ ...facts, command: email }),
        decideMemberInvitation({ ...facts, command: link }),
      ],
      expected: [{ kind: 'create' }, { kind: 'create' }],
    });
    assert({
      given: 'an address typed with spaces and capitals',
      should: 'store the normalized address',
      actual: email.channel === 'email' ? email.email : null,
      expected: 'friend@example.test',
    });
  });

  test('each refusal has its own reason', () => {
    assert({
      given:
        'a waiting inviter, a spent allowance, the inviter’s own address, a Room they do not host',
      should: 'refuse with the reason the inviter is told',
      actual: [
        decideMemberInvitation({
          ...facts,
          inviterAdmitted: false,
          command: link,
        }),
        decideMemberInvitation({
          ...facts,
          placesHeld: memberInvitationAllowance,
          command: link,
        }),
        decideMemberInvitation({
          ...facts,
          inviterEmail: 'FRIEND@example.test',
          command: email,
        }),
        decideMemberInvitation({
          ...facts,
          hostsRoom: false,
          command: fromRoom,
        }),
      ],
      expected: [
        { kind: 'refused', reason: 'not-admitted' },
        { kind: 'refused', reason: 'allowance-spent' },
        { kind: 'refused', reason: 'own-address' },
        { kind: 'refused', reason: 'room-unavailable' },
      ],
    });
    assert({
      given: 'a Room the inviter hosts while it gathers',
      should: 'create the invitation',
      actual: decideMemberInvitation({
        ...facts,
        hostsRoom: true,
        command: fromRoom,
      }),
      expected: { kind: 'create' },
    });
  });

  test('a youth inviter shares a link and sends no email (DEC-560)', () => {
    assert({
      given: 'an inviter without an adult age record',
      should: 'refuse an email invitation and create a link',
      actual: [
        decideMemberInvitation({
          ...facts,
          inviterAdult: false,
          command: email,
        }),
        decideMemberInvitation({
          ...facts,
          inviterAdult: false,
          command: link,
        }),
      ],
      expected: [
        { kind: 'refused', reason: 'email-needs-adult' },
        { kind: 'create' },
      ],
    });
  });
});

describe('decideInvitationAcceptance', () => {
  const invitee = {
    verified: true,
    erased: false,
    restricted: false,
    state: 'pending',
    ageBand: '16-17',
    verifiedEmail: 'friend@example.test',
  };
  const emailInvitation = {
    state: 'pending' as const,
    expiresAt: later,
    channel: 'email' as const,
    email: 'friend@example.test',
  };
  const linkInvitation = {
    ...emailInvitation,
    channel: 'link' as const,
    email: null,
  };
  const accept = (
    overrides: Partial<Parameters<typeof decideInvitationAcceptance>[0]>,
  ) =>
    decideInvitationAcceptance({
      invitation: emailInvitation,
      presented: { kind: 'email' },
      invitee,
      inviterAdmitted: true,
      at,
      ...overrides,
    });

  test('only the invitation’s person, admissible by a claim, accepts', () => {
    assert({
      given:
        'the verified address, the held link, another address, a forwarded link without the cookie, and the link’s digest presented as email',
      should: 'accept only the address and the held link',
      actual: [
        accept({}),
        accept({
          invitation: linkInvitation,
          presented: { kind: 'link', digestMatches: true },
        }),
        accept({
          invitee: { ...invitee, verifiedEmail: 'other@example.test' },
        }),
        accept({
          invitation: linkInvitation,
          presented: { kind: 'link', digestMatches: false },
        }),
        accept({ invitation: linkInvitation, presented: { kind: 'email' } }),
      ],
      expected: [
        { kind: 'accept' },
        { kind: 'accept' },
        { kind: 'refused', reason: 'not-yours' },
        { kind: 'refused', reason: 'not-yours' },
        { kind: 'refused', reason: 'not-yours' },
      ],
    });
  });

  test('the gate’s own claim rule and the invitation’s state hold', () => {
    assert({
      given:
        'an unverified, under-age, already approved and restricted account, an expired invitation and an inviter no longer admitted',
      should: 'refuse each, admitting nobody',
      actual: [
        accept({ invitee: { ...invitee, verified: false } }),
        accept({ invitee: { ...invitee, ageBand: null } }),
        accept({ invitee: { ...invitee, state: 'approved' } }),
        accept({ invitee: { ...invitee, restricted: true } }),
        accept({ invitation: { ...emailInvitation, expiresAt: before } }),
        accept({ invitation: { ...emailInvitation, state: 'accepted' } }),
        accept({ inviterAdmitted: false }),
      ],
      expected: [
        { kind: 'refused', reason: 'not-admissible' },
        { kind: 'refused', reason: 'not-admissible' },
        { kind: 'refused', reason: 'not-admissible' },
        { kind: 'refused', reason: 'not-admissible' },
        { kind: 'refused', reason: 'closed' },
        { kind: 'refused', reason: 'closed' },
        { kind: 'refused', reason: 'inviter-not-admitted' },
      ],
    });
  });
});

describe('arrivalOf', () => {
  test('the inviter’s Room, else the inviter’s profile', () => {
    const room = { roomId: 'r'.repeat(24), seat: 'side' as const };
    assert({
      given: 'a Room whose invitation was issued, one refused, and no Room',
      should: 'land in the Room only when its seat was offered',
      actual: [
        arrivalOf({ room, roomInvitationIssued: true, inviterUsername: 'ana' }),
        arrivalOf({
          room,
          roomInvitationIssued: false,
          inviterUsername: 'ana',
        }),
        arrivalOf({
          room: null,
          roomInvitationIssued: false,
          inviterUsername: 'ana',
        }),
      ],
      expected: [
        { kind: 'room', roomId: room.roomId },
        { kind: 'profile', username: 'ana' },
        { kind: 'profile', username: 'ana' },
      ],
    });
  });
});
