import { sha3Hex } from '@daisy/digest';
import { requireTestServices } from '@daisy/config';
import { hostWaits } from '@daisy/worker/host';
import { createId } from '@paralleldrive/cuid2';
import { memberInvitationAllowance } from '@daisy/protocol/member-invitation';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createMemberInvitationStore } from '../src/stores/member-invitations';
import { createMailStore } from '../src/stores/mail';
import { openDatabaseResources } from '../src/resources';
import { memberInvitationPrivacyAdopter } from '../src/member-invitation-privacy';
import { drizzle } from 'drizzle-orm/bun-sql';
import { withFixture, type Fixture } from './constraint-helpers';
import { pendingAccount } from './operator-accounts.test-support';

setupRitewayBun();
const { databaseUrl: url } = requireTestServices(process.env);

const at = () => new Date().toISOString();
/** The gate's participant rule, as the web app injects it. */
const admitted = (account: {
  readonly beta: { readonly state: string } | null;
  readonly restricted: boolean;
  readonly erased: boolean;
}) =>
  account.beta?.state === 'approved' && !account.restricted && !account.erased;

const approvedMember = async (f: Fixture, birthMonth = '1990-01') => {
  const account = await pendingAccount(f);
  await f.sql`update account_beta_access set state='approved', revision=2, decided_at=now() where user_id=${account.userId}`;
  await f.sql`update account_age set birth_month=${birthMonth} where user_id=${account.userId}`;
  return account;
};

/** Each test's store, with every row it wrote removed before the fixture's users go. */
const withStore = (
  body: (
    f: Fixture,
    store: ReturnType<typeof createMemberInvitationStore> &
      Pick<ReturnType<typeof createMailStore>, 'readMailIntentDelivery'>,
  ) => Promise<void>,
) =>
  withFixture(url, async (f) => {
    const resources = openDatabaseResources({ url, waits: hostWaits });
    const store = {
      ...createMemberInvitationStore(resources),
      readMailIntentDelivery: createMailStore(resources).readMailIntentDelivery,
    };
    try {
      await body(f, store);
    } finally {
      const users = f.tracked.get('users') ?? [];
      await f.sql`delete from mail_intents where member_invitation_id in (
        select id from member_invitations where inviter_user_id in ${f.sql(users)})`;
      await f.sql`delete from notifications where user_id in ${f.sql(users)}`;
      await f.sql`delete from member_invitations where inviter_user_id in ${f.sql(users)}`;
      await resources.close();
    }
  });

const link = (room = null) => ({ channel: 'link' as const, room });
const email = (address: string) => ({
  channel: 'email' as const,
  email: address,
  room: null,
});

describe('member invitations (LAUNCH-13)', () => {
  test('the allowance is one value, and a youth inviter shares links only', async () => {
    await withStore(async (f, store) => {
      const inviter = await approvedMember(f);
      const youth = await approvedMember(f, '2011-06');
      const results = [];
      for (let index = 0; index <= memberInvitationAllowance; index += 1)
        results.push(
          await store.createMemberInvitation({
            inviterUserId: inviter.userId,
            command: link(),
            linkDigest: sha3Hex(createId()),
            at: at(),
            nextId: createId,
            admitted,
          }),
        );
      const youthEmail = await store.createMemberInvitation({
        inviterUserId: youth.userId,
        command: email(`${createId()}@example.test`),
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      const listed = await store.listMemberInvitations({
        inviterUserId: inviter.userId,
        at: at(),
        limit: 50,
      });
      assert({
        given: `${memberInvitationAllowance + 1} link invitations, then a youth member's email invitation`,
        should:
          'create the allowance and refuse the next, and refuse email for a member under 18',
        actual: {
          kinds: results.map((result) => result.kind),
          last: results.at(-1),
          youthEmail,
          placesHeld: listed.placesHeld,
          emailOffered: listed.emailOffered,
        },
        expected: {
          kinds: [
            ...Array(memberInvitationAllowance).fill('created'),
            'refused',
          ],
          last: { kind: 'refused', reason: 'allowance-spent' },
          youthEmail: { kind: 'refused', reason: 'email-needs-adult' },
          placesHeld: memberInvitationAllowance,
          emailOffered: true,
        },
      });
    });
  });

  test('a link admits exactly the account that holds it, through the gate', async () => {
    await withStore(async (f, store) => {
      const inviter = await approvedMember(f);
      const newcomer = await pendingAccount(f);
      const stranger = await pendingAccount(f);
      const digest = sha3Hex(createId());
      const created = await store.createMemberInvitation({
        inviterUserId: inviter.userId,
        command: link(),
        linkDigest: digest,
        at: at(),
        nextId: createId,
        admitted,
      });
      if (created.kind !== 'created') throw new Error('not created');
      const offer = await store.readInvitationOffer({
        userId: newcomer.userId,
        linkDigest: digest,
        at: at(),
        admitted,
      });
      const forwarded = await store.acceptMemberInvitation({
        userId: stranger.userId,
        invitationId: created.invitationId,
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      const accepted = await store.acceptMemberInvitation({
        userId: newcomer.userId,
        invitationId: created.invitationId,
        linkDigest: digest,
        at: at(),
        nextId: createId,
        admitted,
      });
      const again = await store.acceptMemberInvitation({
        userId: stranger.userId,
        invitationId: created.invitationId,
        linkDigest: digest,
        at: at(),
        nextId: createId,
        admitted,
      });
      const [access] =
        await f.sql`select state from account_beta_access where user_id=${newcomer.userId}`;
      const [event] = await f.sql`select principal from account_access_events
        where user_id=${newcomer.userId} and to_state='approved'`;
      const [row] =
        await f.sql`select state, link_digest, accepted_user_id from member_invitations
        where id=${created.invitationId}`;
      const [told] =
        await f.sql`select kind from notifications where user_id=${inviter.userId}
        and member_invitation_id=${created.invitationId}`;
      const [strangerAccess] =
        await f.sql`select state from account_beta_access where user_id=${stranger.userId}`;
      assert({
        given:
          'a link held by the newcomer, then the same invitation presented without it and after it was spent',
        should:
          'offer and admit only the holder, through the gate under the invitation principal, spend the link and tell the inviter',
        actual: {
          offered: offer?.invitationId === created.invitationId,
          forwarded,
          accepted: accepted.kind,
          again,
          access: access?.state,
          principal: event?.principal,
          row: {
            state: row?.state,
            link_digest: row?.link_digest,
            accepted_user_id: row?.accepted_user_id,
          },
          told: told?.kind,
          strangerAccess: strangerAccess?.state,
        },
        expected: {
          offered: true,
          forwarded: { kind: 'refused', reason: 'not-yours' },
          accepted: 'accepted',
          again: { kind: 'refused', reason: 'closed' },
          access: 'approved',
          principal: `invitation:${created.invitationId}`,
          row: {
            state: 'accepted',
            link_digest: null,
            accepted_user_id: newcomer.userId,
          },
          told: 'member_invitation_accepted',
          strangerAccess: 'pending',
        },
      });
    });
  });

  test('an invitee who reaches a first Round gives the place back and is counted', async () => {
    await withStore(async (f, store) => {
      const inviter = await approvedMember(f);
      const newcomer = await pendingAccount(f);
      const digest = sha3Hex(createId());
      const created = await store.createMemberInvitation({
        inviterUserId: inviter.userId,
        command: link(),
        linkDigest: digest,
        at: at(),
        nextId: createId,
        admitted,
      });
      if (created.kind !== 'created') throw new Error('not created');
      await store.acceptMemberInvitation({
        userId: newcomer.userId,
        invitationId: created.invitationId,
        linkDigest: digest,
        at: at(),
        nextId: createId,
        admitted,
      });
      const read = async () => ({
        places: (
          await store.listMemberInvitations({
            inviterUserId: inviter.userId,
            at: at(),
            limit: 50,
          })
        ).placesHeld,
        summary: await store.memberInvitationSummary({ at: at() }),
      });
      const before = await read();
      const invitedBy = await store.readOwnInviter(newcomer.userId);
      // A block either way hides the inviter, as does a closed inviter.
      const blockedBy = async (inviterBlocks: boolean) => {
        const [low, high] = [inviter.actorId, newcomer.actorId].sort();
        const lowBlocks = (low === inviter.actorId) === inviterBlocks;
        await f.sql`insert into contact_pairs (low_actor_id,high_actor_id,low_blocks_high,high_blocks_low)
          values (${low!},${high!},${lowBlocks},${!lowBlocks})`;
        try {
          return await store.readOwnInviter(newcomer.userId);
        } finally {
          // The pair restricts actor deletion: the fixture's teardown needs it gone.
          await f.sql`delete from contact_pairs where low_actor_id=${low!} and high_actor_id=${high!}`;
        }
      };
      const hidden = [await blockedBy(true), await blockedBy(false)];
      await f.sql`update users set deleted_at=now(),email=null,name='',image=null where id=${inviter.userId}`;
      hidden.push(await store.readOwnInviter(newcomer.userId));
      await f.sql`update users set deleted_at=null where id=${inviter.userId}`;
      const roundId = await f.round({});
      await f.seat(roundId, 'affirmative', 0, newcomer.actorId);
      const after = await read();
      const invitedByAfter = await store.readOwnInviter(newcomer.userId);
      const [inviterRow] =
        await f.sql`select username from users where id=${inviter.userId}`;
      assert({
        given:
          'the newcomer the invitation admitted: before a first Round, blocked by and blocking the inviter, with the inviter closed, and after a first Round',
        should:
          'name their inviter on their Home only while unblocked, live and before a first Round (LAUNCH-14.9)',
        actual: [
          invitedBy,
          ...hidden,
          invitedByAfter,
          await store.readOwnInviter(inviter.userId),
        ],
        expected: [inviterRow?.username, null, null, null, null, null],
      });
      assert({
        given:
          'an accepted invitation, before and after its person sits in a Round',
        should:
          'hold a place until then and free it after, and count one more who reached a first Round',
        actual: {
          places: [before.places, after.places],
          recent:
            after.summary.recent.reachedFirstRound -
            before.summary.recent.reachedFirstRound,
          allTime:
            after.summary.allTime.reachedFirstRound -
            before.summary.allTime.reachedFirstRound,
          accepted: after.summary.allTime.accepted >= 1,
        },
        expected: { places: [1, 0], recent: 1, allTime: 1, accepted: true },
      });
    });
  });

  test('an email invitation admits its verified address and supersedes the others', async () => {
    await withStore(async (f, store) => {
      const first = await approvedMember(f);
      const second = await approvedMember(f);
      const newcomer = await pendingAccount(f);
      const address = `${newcomer.userId}@operator.invalid`;
      const invite = (inviterUserId: string) =>
        store.createMemberInvitation({
          inviterUserId,
          command: email(address),
          linkDigest: null,
          at: at(),
          nextId: createId,
          admitted,
        });
      const a = await invite(first.userId);
      const b = await invite(second.userId);
      if (a.kind !== 'created' || b.kind !== 'created')
        throw new Error('not created');
      const offer = await store.readInvitationOffer({
        userId: newcomer.userId,
        linkDigest: null,
        at: at(),
        admitted,
      });
      const accepted = await store.acceptMemberInvitation({
        userId: newcomer.userId,
        invitationId: a.invitationId,
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      const [secondExport] =
        (
          await memberInvitationPrivacyAdopter.export(
            drizzle({ client: f.sql }),
            {
              userId: second.userId,
              actorId: second.actorId,
            },
          )
        ).member_invitations ?? [];
      const secondView = await store.listMemberInvitations({
        inviterUserId: second.userId,
        at: at(),
        limit: 50,
      });
      const rows = await f.sql`select id, state, email from member_invitations
        where id in ${f.sql([a.invitationId, b.invitationId])} order by created_at, id`;
      const mail =
        await f.sql`select member_invitation_id, state from mail_intents
        where member_invitation_id in ${f.sql([a.invitationId, b.invitationId])}`;
      assert({
        given:
          'two members inviting the same address, and its verified account accepting',
        should:
          'offer the oldest, admit it, clear its address, supersede the other and cancel both unsent mails',
        actual: {
          offered: offer?.invitationId,
          accepted: accepted.kind,
          states: Object.fromEntries(
            rows.map(
              (row: { id: string; state: string; email: string | null }) => [
                row.id === a.invitationId ? 'a' : 'b',
                [row.state, row.email],
              ],
            ),
          ),
          mail: mail.map((row: { state: string }) => row.state).sort(),
          secondView: {
            status: secondView.invitations[0]?.status,
            placesHeld: secondView.placesHeld,
            exported: [secondExport?.state, secondExport?.ended_at],
          },
        },
        expected: {
          offered: a.invitationId,
          accepted: 'accepted',
          states: { a: ['accepted', null], b: ['superseded', address] },
          mail: ['cancelled', 'cancelled'],
          // The other inviter learns nothing: theirs still waits and holds its place.
          secondView: {
            status: 'pending',
            placesHeld: 1,
            // Their own data export reads the same: waiting, with no end.
            exported: ['pending', null],
          },
        },
      });
    });
  });

  test('two workers never both mail one address: the earlier claim sends', async () => {
    await withStore(async (f, store) => {
      const first = await approvedMember(f);
      const second = await approvedMember(f);
      const address = `${createId()}@example.test`;
      const owe = async (inviterUserId: string) => {
        const created = await store.createMemberInvitation({
          inviterUserId,
          command: email(address),
          linkDigest: null,
          at: at(),
          nextId: createId,
          admitted,
        });
        if (created.kind !== 'created') throw new Error('not created');
        const [intent] = await f.sql`select id from mail_intents
          where member_invitation_id=${created.invitationId}`;
        return String(intent?.id);
      };
      const ids = [await owe(first.userId), await owe(second.userId)].sort();
      // The higher id is claimed first: order by claim, never by a random id.
      const [low, high] = ids as [string, string];
      const lease = (id: string, seconds: number) =>
        f.sql`update mail_intents set state='leased', attempts=1,
          lease_token_digest=${sha3Hex(createId())},
          lease_expires_at=now() + (${seconds} * interval '1 second')
          where id=${id}`;
      await lease(high, 50);
      const highAlone = await store.readMailIntentDelivery(high);
      await lease(low, 60);
      const lowAfter = await store.readMailIntentDelivery(low);
      const highAgain = await store.readMailIntentDelivery(high);
      assert({
        given:
          'two invitations to one address, the higher id claimed and read first, then the lower',
        should:
          'let the earlier claim decide on every read and make the later one wait, whatever the ids',
        actual: [highAlone, lowAfter, highAgain].map((read) =>
          read.kind === 'member-invitation'
            ? [read.addressBusy, read.addressMailedRecently]
            : read.kind,
        ),
        // The later claim waits for the earlier one; nothing was sent yet.
        expected: [
          [false, false],
          [true, false],
          [false, false],
        ],
      });
    });
  });

  test('a first send whose reply was lost and that waits to retry still holds the address (ISSUE-1592)', async () => {
    await withStore(async (f, store) => {
      const first = await approvedMember(f);
      const second = await approvedMember(f);
      const address = `${createId()}@example.test`;
      const owe = async (inviterUserId: string) => {
        const created = await store.createMemberInvitation({
          inviterUserId,
          command: email(address),
          linkDigest: null,
          at: at(),
          nextId: createId,
          admitted,
        });
        if (created.kind !== 'created') throw new Error('not created');
        const [intent] = await f.sql`select id from mail_intents
          where member_invitation_id=${created.invitationId}`;
        return String(intent?.id);
      };
      const retrying = await owe(first.userId);
      const sibling = await owe(second.userId);
      // The first send's reply was lost: it waits in the queue to retry, unended.
      await f.sql`update mail_intents set state='queued', attempts=1,
        last_error_code='delivery-unknown', next_attempt_at=now() + interval '5 minutes'
        where id=${retrying}`;
      await f.sql`update mail_intents set state='leased', attempts=1,
        lease_token_digest=${sha3Hex(createId())},
        lease_expires_at=now() + interval '1 minute'
        where id=${sibling}`;
      const read = await store.readMailIntentDelivery(sibling);
      assert({
        given:
          'an invitation email to an address whose sibling first send ended delivery-unknown and is queued for retry',
        should: 'count the sibling as perhaps sent to that address',
        actual:
          read.kind === 'member-invitation'
            ? [read.addressBusy, read.addressMailedRecently]
            : read.kind,
        expected: [false, true],
      });
    });
  });

  test('the /beta offer skips an invitation whose inviter is no longer admitted', async () => {
    await withStore(async (f, store) => {
      const revoked = await approvedMember(f);
      const admittedInviter = await approvedMember(f);
      const newcomer = await pendingAccount(f);
      const address = `${newcomer.userId}@operator.invalid`;
      const digest = sha3Hex(createId());
      const byRevoked = await store.createMemberInvitation({
        inviterUserId: revoked.userId,
        command: link(),
        linkDigest: digest,
        at: at(),
        nextId: createId,
        admitted,
      });
      const byRevokedEmail = await store.createMemberInvitation({
        inviterUserId: revoked.userId,
        command: email(address),
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      const byAdmitted = await store.createMemberInvitation({
        inviterUserId: admittedInviter.userId,
        command: email(address),
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      if (
        byRevoked.kind !== 'created' ||
        byRevokedEmail.kind !== 'created' ||
        byAdmitted.kind !== 'created'
      )
        throw new Error('not created');
      await f.sql`update account_beta_access set state='revoked', revision=3, decided_at=now() where user_id=${revoked.userId}`;
      const offer = (linkDigest: string | null) =>
        store.readInvitationOffer({
          userId: newcomer.userId,
          linkDigest,
          at: at(),
          admitted,
        });
      assert({
        given:
          'a revoked inviter’s link held and older email invitation, and an admitted member’s email invitation',
        should: 'offer the admitted member’s, with or without the held link',
        actual: [
          (await offer(digest))?.invitationId,
          (await offer(null))?.invitationId,
        ],
        expected: [byAdmitted.invitationId, byAdmitted.invitationId],
      });
    });
  });

  test('the /beta offer reads past ten skipped invitations to an admitted inviter’s (ISSUE-1593)', async () => {
    await withStore(async (f, store) => {
      const newcomer = await pendingAccount(f);
      const address = `${newcomer.userId}@operator.invalid`;
      // Eleven older invitations from three inviters later withdrawn from the beta.
      const revoked = [
        await approvedMember(f),
        await approvedMember(f),
        await approvedMember(f),
      ];
      for (const [index, inviter] of revoked.entries())
        for (let sent = 0; sent < (index === 2 ? 1 : 5); sent += 1) {
          const made = await store.createMemberInvitation({
            inviterUserId: inviter.userId,
            command: email(address),
            linkDigest: null,
            at: at(),
            nextId: createId,
            admitted,
          });
          if (made.kind !== 'created') throw new Error('not created');
        }
      const admittedInviter = await approvedMember(f);
      const byAdmitted = await store.createMemberInvitation({
        inviterUserId: admittedInviter.userId,
        command: email(address),
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      if (byAdmitted.kind !== 'created') throw new Error('not created');
      for (const inviter of revoked)
        await f.sql`update account_beta_access set state='revoked', revision=3, decided_at=now() where user_id=${inviter.userId}`;
      const offer = await store.readInvitationOffer({
        userId: newcomer.userId,
        linkDigest: null,
        at: at(),
        admitted,
      });
      assert({
        given:
          'eleven older invitations from inviters no longer admitted, then one from an admitted member',
        should: 'offer the admitted member’s',
        actual: offer?.invitationId,
        expected: byAdmitted.invitationId,
      });
    });
  });

  test('the sweep ends mail still owed before it deletes, and an unverified address reads nothing', async () => {
    await withStore(async (f, store) => {
      const inviter = await approvedMember(f);
      const address = `${createId()}@example.test`;
      const created = await store.createMemberInvitation({
        inviterUserId: inviter.userId,
        command: email(address),
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      if (created.kind !== 'created') throw new Error('not created');
      const [intent] =
        await f.sql`select id from mail_intents where member_invitation_id=${created.invitationId}`;
      // Someone signed up with that address and never verified it.
      const squatter = await f.user();
      await f.sql`update users set email=${address}, email_verified=false where id=${squatter}`;
      const squatterExport = await memberInvitationPrivacyAdopter.export(
        drizzle({ client: f.sql }),
        { userId: squatter, actorId: createId() },
      );
      // Still queued, long past its expiry: a stalled queue.
      await f.sql`update member_invitations set created_at=now() - interval '60 days',
        expires_at=now() - interval '46 days' where id=${created.invitationId}`;
      const purged = await store.purgeLapsedMemberInvitations({
        before: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        limit: 100,
      });
      const [row] =
        await f.sql`select count(*)::int as c from member_invitations where id=${created.invitationId}`;
      const [mail] =
        await f.sql`select state, member_invitation_id from mail_intents where id=${intent?.id}`;
      await f.sql`delete from mail_intents where id=${intent?.id}`;
      assert({
        given:
          'an unverified account at an invited address, then a sweep over an invitation whose mail is still queued',
        should:
          'export nothing to the unverified account, and cancel the mail before deleting the invitation',
        actual: {
          squatter: squatterExport.member_invitations?.length,
          purged: purged >= 1,
          row: row?.c,
          mail: [mail?.state, mail?.member_invitation_id],
        },
        expected: {
          squatter: 0,
          purged: true,
          row: 0,
          mail: ['cancelled', null],
        },
      });
    });
  });

  test('withdrawal, the owner counts, erasure and retention', async () => {
    await withStore(async (f, store) => {
      const inviter = await approvedMember(f);
      const created = await store.createMemberInvitation({
        inviterUserId: inviter.userId,
        command: email(`${createId()}@example.test`),
        linkDigest: null,
        at: at(),
        nextId: createId,
        admitted,
      });
      if (created.kind !== 'created') throw new Error('not created');
      const before = await store.memberInvitationSummary({ at: at() });
      const withdrawn = await store.withdrawMemberInvitation({
        inviterUserId: inviter.userId,
        invitationId: created.invitationId,
      });
      const [mail] =
        await f.sql`select id, state from mail_intents where member_invitation_id=${created.invitationId}`;
      // An invitation that expired more than 30 days ago is swept.
      await f.sql`update member_invitations set created_at=now() - interval '60 days',
        expires_at=now() - interval '46 days' where id=${created.invitationId}`;
      const purged = await store.purgeLapsedMemberInvitations({
        before: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        limit: 100,
      });
      // The sweep unlinked its ended mail; it is this suite's to remove.
      await f.sql`delete from mail_intents where id=${mail?.id}`;
      const second = await store.createMemberInvitation({
        inviterUserId: inviter.userId,
        command: link(),
        linkDigest: sha3Hex(createId()),
        at: at(),
        nextId: createId,
        admitted,
      });
      const subject = { userId: inviter.userId, actorId: inviter.actorId };
      const exported = await memberInvitationPrivacyAdopter.export(
        drizzle({ client: f.sql }),
        subject,
      );
      await memberInvitationPrivacyAdopter.erase(
        drizzle({ client: f.sql }),
        subject,
        { now: at() },
      );
      const [left] =
        await f.sql`select count(*)::int as c from member_invitations where inviter_user_id=${inviter.userId}`;
      assert({
        given:
          'an email invitation withdrawn, swept after expiry, then a link erased with its inviter',
        should:
          'count it as sent, cancel its mail, sweep it, and leave nothing of the erased inviter',
        actual: {
          counted: before.recent.sent >= 1,
          withdrawn,
          mail: mail?.state,
          purged: purged >= 1,
          second: second.kind,
          exported: exported.member_invitations?.length,
          left: left?.c,
        },
        expected: {
          counted: true,
          withdrawn: 'withdrawn',
          mail: 'cancelled',
          purged: true,
          second: 'created',
          exported: 1,
          left: 0,
        },
      });
    });
  });
});
