import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { decideMemberInvitationDelivery } from './invitation-delivery';
import { renderMemberInvitation } from './invitation-email';
import {
  invitationCookie,
  invitationLinkDigest,
  invitationLinkPath,
  isInvitationToken,
  newInvitationToken,
  presentedInvitationDigest,
} from './link-token';

setupRitewayBun();

type Read = Parameters<typeof decideMemberInvitationDelivery>[0];
const inviterAccount = { userId: 'u'.repeat(24) } as NonNullable<
  Read['inviterAccount']
>;
const read: Read = {
  kind: 'member-invitation',
  sendBefore: '2026-12-01T23:00:00.000Z',
  open: true,
  to: 'friend@example.test',
  inviter: 'ana',
  inviterAccount,
  inviterAdult: true,
  addressAccounts: [],
  addressMailedRecently: false,
  addressBusy: false,
};
const admitted = () => true;

describe('decideMemberInvitationDelivery (LAUNCH-13.2)', () => {
  test('an open invitation from an admitted adult to a new address is sent', () => {
    assert({
      given: 'an open invitation, no account at the address, none mailed today',
      should: 'send to the address, naming the inviter',
      actual: decideMemberInvitationDelivery(read, admitted),
      expected: {
        kind: 'member-invitation',
        to: 'friend@example.test',
        inviter: 'ana',
        sendBefore: read.sendBefore,
      },
    });
    assert({
      given:
        'a verified account at the address that still waits, or has no username yet',
      should: 'still send: they can accept it',
      actual: [
        decideMemberInvitationDelivery(
          {
            ...read,
            addressAccounts: [
              { state: 'pending', restricted: false },
              { state: null, restricted: false },
            ],
          },
          admitted,
        ).kind,
      ],
      expected: ['member-invitation'],
    });
  });

  test('each reason it is no longer owed', () => {
    const notOwed = { kind: 'not-owed' };
    assert({
      given:
        'a closed invitation, a gone inviter, a no-longer-admitted inviter, a youth inviter, an address mailed today, an address already in, paused or restricted',
      should: 'owe nothing, whatever the inviter was told',
      actual: [
        decideMemberInvitationDelivery({ ...read, open: false }, admitted),
        decideMemberInvitationDelivery({ ...read, inviter: null }, admitted),
        decideMemberInvitationDelivery(read, () => false),
        decideMemberInvitationDelivery(
          { ...read, inviterAdult: false },
          admitted,
        ),
        decideMemberInvitationDelivery(
          { ...read, addressMailedRecently: true },
          admitted,
        ),
        decideMemberInvitationDelivery(
          {
            ...read,
            addressAccounts: [{ state: 'approved', restricted: false }],
          },
          admitted,
        ),
        decideMemberInvitationDelivery(
          {
            ...read,
            addressAccounts: [{ state: 'revoked', restricted: false }],
          },
          admitted,
        ),
        decideMemberInvitationDelivery(
          {
            ...read,
            addressAccounts: [{ state: 'pending', restricted: true }],
          },
          admitted,
        ),
      ],
      expected: Array(8).fill(notOwed),
    });
    assert({
      given: 'an invitation behind another to its address, claimed first',
      should: 'wait for that one, not cancel',
      actual: decideMemberInvitationDelivery(
        { ...read, addressBusy: true },
        admitted,
      ),
      expected: { kind: 'wait' },
    });
  });
});

test('the invitation email names the inviter and carries no secret', () => {
  const email = renderMemberInvitation({
    inviter: 'ana',
    url: 'https://daisy.test/beta',
  });
  assert({
    given: 'an invitation from @ana',
    should: 'name @ana in the subject and link only to /beta',
    actual: {
      subject: email.subject,
      linksBeta: email.html.includes('https://daisy.test/beta'),
      days: email.text.includes('14 days'),
    },
    expected: {
      subject: '@ana invited you to debate on Daisy',
      linksBeta: true,
      days: true,
    },
  });
});

describe('the link token', () => {
  test('a CSPRNG token, stored only as its digest, moved into an HttpOnly cookie', () => {
    const token = newInvitationToken(() => new Uint8Array(32).fill(7));
    const cookie = invitationCookie(token, { secure: true });
    assert({
      given: 'a fresh token and its cookie',
      should:
        'be 43 base64url characters, link as /invite/link?token=<token>, and be read back as its digest only from its own cookie',
      actual: {
        shape: isInvitationToken(token),
        path: invitationLinkPath(token),
        flags: ['HttpOnly', 'SameSite=Lax', 'Secure'].every((flag) =>
          cookie.includes(flag),
        ),
        presented: presentedInvitationDigest(
          `other=1; ${cookie.split(';')[0]}`,
        ),
        forged: presentedInvitationDigest('daisy_member_invitation=short'),
        none: presentedInvitationDigest(null),
      },
      expected: {
        shape: true,
        path: `/invite/link?token=${token}`,
        flags: true,
        presented: invitationLinkDigest(token),
        forged: null,
        none: null,
      },
    });
  });
});
