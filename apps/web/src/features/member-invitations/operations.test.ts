import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createAppError } from '@daisy/errors';
import type { MemberInvitationStore } from '@daisy/db/stores/member-invitations';
import {
  acceptMemberInvitation,
  createMemberInvitation,
  type IssueRoomInvitation,
} from './operations';
import { invitationLinkDigest } from './link-token';

setupRitewayBun();

type Store = Pick<
  MemberInvitationStore,
  | 'createMemberInvitation'
  | 'withdrawMemberInvitation'
  | 'acceptMemberInvitation'
>;
const clock = { now: () => '2026-12-01T12:00:00.000Z' };
const nextId = () => 'n'.repeat(24);
const inviter = {
  userId: 'a'.repeat(24),
  actorId: 'b'.repeat(24),
  username: 'ana',
};
const room = { roomId: 'r'.repeat(24), seat: 'side' as const };

const storeWith = (overrides: Partial<Store>): Store => ({
  createMemberInvitation: async () => {
    throw new Error('unexpected create');
  },
  withdrawMemberInvitation: async () => 'unchanged',
  acceptMemberInvitation: async () => ({
    kind: 'accepted',
    invitationId: 'i'.repeat(24),
    inviter,
    invitee: { username: 'kai' },
    room,
  }),
  ...overrides,
});

const accept = (store: Store, issueRoomInvitation: IssueRoomInvitation) =>
  acceptMemberInvitation(
    { store, nextId, clock, issueRoomInvitation },
    { userId: 'k'.repeat(24) },
    { invitationId: 'i'.repeat(24), linkDigest: null },
  );

describe('acceptMemberInvitation (LAUNCH-13.4)', () => {
  test('an invitation from a Room hands over to the inviter’s Room invitation', async () => {
    const issued: unknown[] = [];
    const answer = await accept(storeWith({}), async (by, input) => {
      issued.push({ by, input });
    });
    assert({
      given: 'an accepted invitation from a Room',
      should:
        'issue the Room invitation as the inviter for the newcomer’s seat, and land them in the Room',
      actual: { answer, issued },
      expected: {
        answer: { kind: 'accepted', href: `/rooms/${room.roomId}` },
        issued: [
          {
            by: { userId: inviter.userId, actorId: inviter.actorId },
            input: { roomId: room.roomId, username: 'kai', seat: 'side' },
          },
        ],
      },
    });
  });

  test('a Room refusal, or no Room, lands on the inviter’s profile', async () => {
    const refused = await accept(storeWith({}), async () => {
      throw createAppError('CONFLICT');
    });
    const noRoom = await accept(
      storeWith({
        acceptMemberInvitation: async () => ({
          kind: 'accepted',
          invitationId: 'i'.repeat(24),
          inviter,
          invitee: { username: 'kai' },
          room: null,
        }),
      }),
      async () => {
        throw new Error('no Room to invite to');
      },
    );
    assert({
      given: 'the Room refusing the seat, and an invitation from no Room',
      should: 'land on the inviter’s profile, where Challenge is',
      actual: [refused, noRoom],
      expected: [
        { kind: 'accepted', href: '/profile/ana' },
        { kind: 'accepted', href: '/profile/ana' },
      ],
    });
  });

  test('any other hand-off failure is reported, and the newcomer still arrives', async () => {
    const reported: unknown[] = [];
    const store = storeWith({});
    const answer = await acceptMemberInvitation(
      {
        store,
        nextId,
        clock,
        issueRoomInvitation: async () => {
          throw new Error('database unavailable');
        },
        handoffFailed: (error) => reported.push(error),
      },
      { userId: 'k'.repeat(24) },
      { invitationId: 'i'.repeat(24), linkDigest: null },
    );
    assert({
      given:
        'a Room hand-off that fails with an infrastructure error after admission',
      should:
        'report it and land the admitted newcomer on the inviter’s profile',
      actual: { answer, reported: reported.length },
      expected: {
        answer: { kind: 'accepted', href: '/profile/ana' },
        reported: 1,
      },
    });
  });

  test('a refusal admits nobody and invites nobody', async () => {
    let issued = false;
    const answer = await accept(
      storeWith({
        acceptMemberInvitation: async () => ({
          kind: 'refused',
          reason: 'not-yours',
        }),
      }),
      async () => {
        issued = true;
      },
    );
    assert({
      given: 'an acceptance the store refuses',
      should: 'answer the refusal and issue no Room invitation',
      actual: { answer, issued },
      expected: {
        answer: { kind: 'refused', reason: 'not-yours' },
        issued: false,
      },
    });
  });
});

describe('createMemberInvitation (LAUNCH-13.1)', () => {
  test('a link’s token is handed back once and only its digest is stored', async () => {
    const stored: unknown[] = [];
    const store = storeWith({
      createMemberInvitation: async (input) => {
        stored.push(input.linkDigest);
        return { kind: 'created', invitationId: 'i'.repeat(24) };
      },
    });
    const token = 'T'.repeat(43);
    const link = await createMemberInvitation(
      { store, nextId, clock, newToken: () => token },
      { userId: inviter.userId },
      { channel: 'link', room: null },
    );
    const email = await createMemberInvitation(
      { store, nextId, clock, newToken: () => token },
      { userId: inviter.userId },
      { channel: 'email', email: 'friend@example.test', room: null },
    );
    assert({
      given: 'a link invitation and an email invitation',
      should:
        'hand back the link path once, store only the token’s digest, and draw no token for email',
      actual: { link, email, stored },
      expected: {
        link: {
          kind: 'created',
          invitationId: 'i'.repeat(24),
          linkPath: `/invite/link?token=${token}`,
        },
        email: {
          kind: 'created',
          invitationId: 'i'.repeat(24),
          linkPath: null,
        },
        stored: [invitationLinkDigest(token), null],
      },
    });
  });
});
