import { addMs } from '@daisy/clock';
import { createAppError } from '@daisy/errors';
import { decideBetaAccessChange } from '@daisy/protocol/beta-access';
import { normalizeEmail } from '@daisy/protocol/email';
import {
  decideInvitationAcceptance,
  decideMemberInvitation,
  holdsAllowancePlace,
  MEMBER_INVITATION_TTL_MS,
  memberInvitationChannels,
  memberInvitationStates,
  memberInvitationStatus,
  type AcceptanceRefusal,
  type InvitationRefusal,
  type InvitationRoom,
  type MemberInvitationChannel,
  type MemberInvitationCommand,
  type MemberInvitationStatus,
  type MemberInvitationSummary,
} from '@daisy/protocol/member-invitation';
import { openRoomStatuses } from '@daisy/protocol/room-contract';
import { idSchema } from '@daisy/protocol/primitives';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { accountIsAdult } from './account-age';
import { normalizedEmailSql } from './email-identity';
import { loadAuthorizationAccount } from './authorization';
import { writeBetaAccessChange } from './beta-access-change';
import { instrumented, type DatabaseEventSink } from './instrumented';
import { listedWord, listedWords } from './lifecycle-sql';
import { lockOpenAccount } from './lock-open-account';
import { mailIntentQueue } from './mail-intent-queue';
import { oweNotifications } from './notifications/owe';
import { query, run } from './raw-rows';
import {
  deleteExpiredBatch,
  requireRetentionBounds,
  type RetentionBatch,
} from './retention';
import { memberInvitations } from './schema/member-invitations';
import { inTransaction, type Tx, type TxSource } from './tx';

/** The authorization facts of one account, as the gate's evaluator reads them. */
type Account = NonNullable<
  Awaited<ReturnType<typeof loadAuthorizationAccount>>
>;
/** The participant rule (`participantAccess` in `@daisy/auth`), injected by the app. */
type Admitted = (account: Account) => boolean;

const word = <const W extends (typeof memberInvitationStates)[number]>(
  state: W,
) => listedWord(memberInvitationStates, state);
const channelWord = (channel: MemberInvitationChannel) =>
  listedWord(memberInvitationChannels, channel);

/** Whether the account `user` holds a seat in any Round: it reached a first Round. */
const reachedFirstRoundSql = (user: SQL): SQL =>
  sql`exists(select 1 from actors fra join round_participants frp on frp.actor_id=fra.id
    where fra.user_id=${user})`;

/**
 * The owner's invitation counts (ADR 0962 §10): of the invitations whose
 * sending `sentIn` admits, how many there are, how many were accepted and how
 * many of those people reached a first Round, as one JSON object. The one
 * definition the Accounts summary and the business overview both read.
 */
export const memberInvitationCountsSql = (sentIn: (sentAt: SQL) => SQL): SQL =>
  sql`(select json_build_object(
    'sent', count(*)::int,
    'accepted', count(*) filter (where counted.state=${word('accepted')})::int,
    'reachedFirstRound', count(*) filter (where counted.state=${word('accepted')}
      and ${reachedFirstRoundSql(sql`counted.accepted_user_id`)})::int)
    from member_invitations counted where ${sentIn(sql`counted.created_at`)})`;

export const memberInvitationCountsSchema = z.object({
  sent: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  reachedFirstRound: z.number().int().nonnegative(),
});

const iso = (column: string) =>
  sql.raw(
    `to_char(${column} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  );

const heldRow = z.object({
  state: z.enum(memberInvitationStates),
  expires_at: z.string(),
  reached: z.boolean(),
});

/** The one read of DEC-560: a member may send invitation email only with an adult age record. */
async function mayEmailInvitations(tx: Tx, inviterUserId: string) {
  const [adult] = await query(
    tx,
    z.object({ adult: z.boolean() }),
    sql`select ${accountIsAdult(sql`${inviterUserId}::text`)} as adult`,
  );
  return adult?.adult === true;
}

/** The places an inviter's invitations hold now, by the protocol's one rule. */
async function placesHeld(tx: Tx, inviterUserId: string, at: string) {
  const rows = await query(
    tx,
    heldRow,
    sql`select state, ${iso('expires_at')} as expires_at,
        ${reachedFirstRoundSql(sql`accepted_user_id`)} as reached
      from member_invitations
      where inviter_user_id=${inviterUserId}
        and state in ${listedWords(memberInvitationStates, ['pending', 'superseded', 'accepted'])}`,
  );
  return rows.filter((row) =>
    holdsAllowancePlace(
      {
        state: row.state,
        expiresAt: row.expires_at,
        reachedFirstRound: row.reached,
      },
      at,
    ),
  ).length;
}

/** The mail an email invitation owes: one, keyed by the invitation. */
const oweInvitationMail = (tx: Tx, id: string, invitationId: string) =>
  run(
    tx,
    sql`insert into mail_intents (id, purpose, member_invitation_id, dedupe_key, next_attempt_at)
      values (${id}, 'member-invitation', ${invitationId}, ${`member-invitation:${invitationId}`}, now())`,
  );

const cancelInvitationMail = (tx: Tx, invitationIds: SQL) =>
  mailIntentQueue.cancelOwed(
    tx,
    sql`member_invitation_id in (${invitationIds})`,
  );

export type CreatedInvitation =
  | { readonly kind: 'created'; readonly invitationId: string }
  | { readonly kind: 'refused'; readonly reason: InvitationRefusal };

export type InvitationListEntry = {
  readonly id: string;
  readonly channel: MemberInvitationChannel;
  /** The address the inviter typed, until the invitation is accepted. */
  readonly email: string | null;
  readonly status: MemberInvitationStatus;
  readonly roomId: string | null;
  /** Who joined from it, while they are a live, named member. */
  readonly member: string | null;
  readonly reachedFirstRound: boolean;
  readonly createdAt: string;
  readonly expiresAt: string;
};

export type InvitationOffer = {
  readonly invitationId: string;
  readonly inviter: string;
  readonly channel: MemberInvitationChannel;
};

export type AcceptedInvitation =
  | {
      readonly kind: 'accepted';
      readonly invitationId: string;
      readonly inviter: {
        readonly userId: string;
        readonly actorId: string;
        readonly username: string;
      };
      readonly invitee: { readonly username: string };
      readonly room: InvitationRoom | null;
    }
  | { readonly kind: 'refused'; readonly reason: AcceptanceRefusal };

const userRow = z.object({
  email: z.string().nullable(),
  email_verified: z.boolean(),
  username: z.string().nullable(),
  actor_id: z.string().nullable(),
});
const readUser = async (tx: Tx, userId: string) =>
  (
    await query(
      tx,
      userRow,
      sql`select u.email, u.email_verified, u.username, a.id as actor_id
        from users u left join actors a on a.user_id=u.id
        where u.id=${userId} and u.deleted_at is null`,
    )
  )[0] ?? null;

const invitationRow = z.object({
  id: z.string(),
  inviter_user_id: z.string(),
  channel: z.enum(memberInvitationChannels),
  email: z.string().nullable(),
  link_digest: z.string().nullable(),
  room_id: z.string().nullable(),
  seat: z.enum(['side', 'speaker', 'judge']).nullable(),
  state: z.enum(memberInvitationStates),
  expires_at: z.string(),
});
const invitationColumns = sql`id, inviter_user_id, channel, email, link_digest, room_id, seat, state,
  ${iso('expires_at')} as expires_at`;

const requireId = (id: string) => {
  if (!idSchema.safeParse(id).success) throw createAppError('VALIDATION');
};
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** How many open invitations the /beta offer weighs at a time; one person rarely has more. */
const OFFER_CANDIDATES = 10;
const offerCandidateRow = z.object({
  id: z.string(),
  inviter_user_id: z.string(),
  inviter: z.string(),
  channel: z.enum(memberInvitationChannels),
  rank: z.number(),
  created_at: z.string(),
});

/**
 * Member invitations (LAUNCH-13). Every writer takes the account fence of
 * the account it acts for first (the user row, as the age step and erasure
 * do), then the invitation's row. Acceptance admits through the gate's one
 * transition and writer, as an operator approval and a preapproval claim do.
 */
export const memberInvitationOperations = ({
  database,
  eventSink,
}: {
  readonly database: TxSource;
  readonly eventSink: DatabaseEventSink | undefined;
}) => ({
  /**
   * Who invited this member into Daisy, for their Home (LAUNCH-14.9): the
   * inviter's username on the invitation they accepted, until they reach a
   * first Round. Null once they have, when no invitation admitted them, when
   * the inviter's account is closed, or across a block either way.
   */
  readOwnInviter: (userId: string): Promise<string | null> =>
    instrumented(eventSink, 'readOwnInviter', async () => {
      const [row] = await query(
        database,
        z.object({ inviter: z.string().min(1) }),
        sql`select iu.username as inviter
          from member_invitations mi
          join users iu on iu.id=mi.inviter_user_id and iu.deleted_at is null
          where mi.accepted_user_id=${userId} and mi.state=${word('accepted')}
            and not ${reachedFirstRoundSql(sql`mi.accepted_user_id`)}
            and not exists (select 1 from actors ia join actors ma on ma.user_id=mi.accepted_user_id
              join contact_pairs p on (p.low_actor_id=ia.id and p.high_actor_id=ma.id)
                or (p.low_actor_id=ma.id and p.high_actor_id=ia.id)
              where ia.user_id=mi.inviter_user_id and (p.low_blocks_high or p.high_blocks_low))
          order by mi.ended_at desc nulls last, mi.id desc limit 1`,
      );
      return row?.inviter ?? null;
    }),
  /** A member sends one invitation; an email one owes its mail in the same transaction. */
  createMemberInvitation: (input: {
    readonly inviterUserId: string;
    readonly command: MemberInvitationCommand;
    /** SHA3-256 of a link invitation's fresh token; null for email. */
    readonly linkDigest: string | null;
    readonly at: string;
    readonly nextId: () => string;
    readonly admitted: Admitted;
  }): Promise<CreatedInvitation> => {
    requireId(input.inviterUserId);
    if (
      (input.command.channel === 'link') !==
      (input.linkDigest !== null &&
        digestSchema.safeParse(input.linkDigest).success)
    )
      throw createAppError('VALIDATION');
    return instrumented(eventSink, 'createMemberInvitation', () =>
      inTransaction(database, async (tx) => {
        await lockOpenAccount(tx, input.inviterUserId);
        const account = await loadAuthorizationAccount(tx, input.inviterUserId);
        const [inviter] = await query(
          tx,
          z.object({ email: z.string().nullable() }),
          sql`select email from users where id=${input.inviterUserId}`,
        );
        const room = input.command.room;
        const hostsRoom =
          room === null
            ? null
            : (
                await query(
                  tx,
                  z.object({ hosts: z.boolean() }),
                  sql`select exists(select 1 from rooms ro join actors ra on ra.id=ro.host_actor_id
                    where ro.id=${room.roomId} and ra.user_id=${input.inviterUserId}
                      and ro.status in ${listedWords(openRoomStatuses, openRoomStatuses)}) as hosts`,
                )
              )[0]?.hosts === true;
        const decision = decideMemberInvitation({
          inviterAdmitted: account !== null && input.admitted(account),
          inviterAdult: await mayEmailInvitations(tx, input.inviterUserId),
          placesHeld: await placesHeld(tx, input.inviterUserId, input.at),
          inviterEmail: inviter?.email ?? null,
          command: input.command,
          hostsRoom,
        });
        if (decision.kind === 'refused') return decision;
        const id = input.nextId();
        await run(
          tx,
          sql`insert into member_invitations
            (id, inviter_user_id, channel, email, link_digest, room_id, seat, state, expires_at, created_at)
          values (${id}, ${input.inviterUserId}, ${input.command.channel},
            ${input.command.channel === 'email' ? input.command.email : null},
            ${input.linkDigest}, ${room?.roomId ?? null}, ${room?.seat ?? null},
            ${word('pending')}, ${addMs(input.at, MEMBER_INVITATION_TTL_MS)}::timestamptz,
            ${input.at}::timestamptz)`,
        );
        if (input.command.channel === 'email')
          await oweInvitationMail(tx, input.nextId(), id);
        return { kind: 'created', invitationId: id } as const;
      }),
    );
  },

  /** The inviter takes back a pending invitation; its unsent mail is cancelled and its link spent. */
  withdrawMemberInvitation: (input: {
    readonly inviterUserId: string;
    readonly invitationId: string;
  }): Promise<'withdrawn' | 'unchanged'> => {
    requireId(input.inviterUserId);
    requireId(input.invitationId);
    return instrumented(eventSink, 'withdrawMemberInvitation', () =>
      inTransaction(database, async (tx) => {
        await lockOpenAccount(tx, input.inviterUserId);
        const ended = await query(
          tx,
          z.object({ id: z.string() }),
          sql`update member_invitations set state=${word('withdrawn')}, ended_at=now(), link_digest=null
            where id=${input.invitationId} and inviter_user_id=${input.inviterUserId}
              -- A superseded one reads to its inviter as waiting, so it withdraws the same way.
              and state in ${listedWords(memberInvitationStates, ['pending', 'superseded'])}
            returning id`,
        );
        if (ended.length === 0) return 'unchanged';
        await cancelInvitationMail(tx, sql`${input.invitationId}`);
        return 'withdrawn';
      }),
    );
  },

  /** Whether a member may send email invitations: an adult age record (DEC-560). */
  memberInvitationEmailOffered: (inviterUserId: string): Promise<boolean> => {
    requireId(inviterUserId);
    return instrumented(eventSink, 'memberInvitationEmailOffered', () =>
      mayEmailInvitations(database, inviterUserId),
    );
  },

  /** The inviter's own invitations, newest first, and the places they hold now. */
  listMemberInvitations: (input: {
    readonly inviterUserId: string;
    readonly at: string;
    readonly limit: number;
  }): Promise<{
    readonly placesHeld: number;
    /** Whether the inviter may send email invitations: an adult age record (DEC-560). */
    readonly emailOffered: boolean;
    readonly invitations: readonly InvitationListEntry[];
  }> => {
    requireId(input.inviterUserId);
    return instrumented(eventSink, 'listMemberInvitations', () =>
      inTransaction(database, async (tx) => {
        const rows = await query(
          tx,
          z.object({
            id: z.string(),
            channel: z.enum(memberInvitationChannels),
            email: z.string().nullable(),
            state: z.enum(memberInvitationStates),
            room_id: z.string().nullable(),
            member: z.string().nullable(),
            reached: z.boolean(),
            created_at: z.string(),
            expires_at: z.string(),
          }),
          sql`select mi.id, mi.channel, mi.email, mi.state, mi.room_id,
              au.username as member, ${reachedFirstRoundSql(sql`mi.accepted_user_id`)} as reached,
              ${iso('mi.created_at')} as created_at, ${iso('mi.expires_at')} as expires_at
            from member_invitations mi
            left join users au on au.id=mi.accepted_user_id and au.deleted_at is null
            where mi.inviter_user_id=${input.inviterUserId}
            order by mi.created_at desc, mi.id desc limit ${input.limit}`,
        );
        return {
          placesHeld: await placesHeld(tx, input.inviterUserId, input.at),
          emailOffered: await mayEmailInvitations(tx, input.inviterUserId),
          invitations: rows.map((row) => ({
            id: row.id,
            channel: row.channel,
            email: row.email,
            status: memberInvitationStatus(
              { state: row.state, expiresAt: row.expires_at },
              input.at,
            ),
            roomId: row.room_id,
            member: row.member,
            reachedFirstRound: row.reached,
            createdAt: row.created_at,
            expiresAt: row.expires_at,
          })),
        };
      }),
    );
  },

  /**
   * Who invited the holder of a link, while the link can be accepted: the
   * page a shared link opens. Null for any other token.
   */
  readLinkInvitation: (input: {
    readonly linkDigest: string;
    readonly at: string;
  }): Promise<{ readonly inviter: string } | null> =>
    instrumented(eventSink, 'readLinkInvitation', async () => {
      if (!digestSchema.safeParse(input.linkDigest).success) return null;
      const [row] = await query(
        database,
        z.object({ inviter: z.string() }),
        sql`select u.username as inviter from member_invitations mi
          join users u on u.id=mi.inviter_user_id and u.deleted_at is null and u.username is not null
          where mi.link_digest=${input.linkDigest} and mi.state=${word('pending')}
            and mi.expires_at > ${input.at}::timestamptz`,
      );
      return row ?? null;
    }),

  /**
   * The invitation a waiting account is offered on /beta: the link it holds
   * first, else the oldest open invitation to its verified address.
   */
  readInvitationOffer: (input: {
    readonly userId: string;
    readonly linkDigest: string | null;
    readonly at: string;
    /** The participant rule: an invitation whose inviter fails it is skipped. */
    readonly admitted: Admitted;
  }): Promise<InvitationOffer | null> => {
    requireId(input.userId);
    return instrumented(eventSink, 'readInvitationOffer', async () => {
      const digest =
        input.linkDigest !== null &&
        digestSchema.safeParse(input.linkDigest).success
          ? input.linkDigest
          : null;
      // Read a page at a time until an invitation that can be accepted, or
      // none: skipped ones never hide one further on (ISSUE-1593).
      const verdicts = new Map<string, boolean>();
      let after: {
        readonly rank: number;
        readonly createdAt: string;
        readonly id: string;
      } | null = null;
      for (;;) {
        const candidates: readonly z.output<typeof offerCandidateRow>[] =
          await query(
            database,
            offerCandidateRow,
            sql`select mi.id, mi.inviter_user_id, iu.username as inviter, mi.channel,
              (case when mi.channel=${channelWord('link')} then 0 else 1 end)::int as rank,
              to_char(mi.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at
            from member_invitations mi
            join users iu on iu.id=mi.inviter_user_id and iu.deleted_at is null and iu.username is not null
            join users me on me.id=${input.userId} and me.deleted_at is null
            where mi.state=${word('pending')} and mi.expires_at > ${input.at}::timestamptz
              and mi.inviter_user_id <> me.id
              and ((mi.channel=${channelWord('link')} and mi.link_digest=${digest})
                or (mi.channel=${channelWord('email')} and me.email_verified
                  and mi.email=${normalizedEmailSql(sql`me.email`)}))
              ${
                after === null
                  ? sql``
                  : sql`and (case when mi.channel=${channelWord('link')} then 0 else 1 end, mi.created_at, mi.id)
                      > (${after.rank}, ${after.createdAt}::timestamptz, ${after.id})`
              }
            order by rank, mi.created_at, mi.id
            limit ${OFFER_CANDIDATES}`,
          );
        // One that can no longer be accepted never hides one that can. An
        // inviter holds at most five invitations, so each inviter is read
        // once: the work follows the distinct inviters, never the pages.
        for (const candidate of candidates) {
          let admitted = verdicts.get(candidate.inviter_user_id);
          if (admitted === undefined) {
            const inviter = await loadAuthorizationAccount(
              database,
              candidate.inviter_user_id,
            );
            admitted = inviter ? input.admitted(inviter) : false;
            verdicts.set(candidate.inviter_user_id, admitted);
          }
          if (admitted)
            return {
              invitationId: candidate.id,
              inviter: candidate.inviter,
              channel: candidate.channel,
            };
        }
        const last = candidates.at(-1);
        if (candidates.length < OFFER_CANDIDATES || last === undefined)
          return null;
        after = { rank: last.rank, createdAt: last.created_at, id: last.id };
      }
    });
  },

  /**
   * The invitee accepts: their waiting account is admitted through the gate's
   * one transition and writer, the invitation records who joined, every other
   * open invitation to that address is superseded, and the inviter is told.
   */
  acceptMemberInvitation: (input: {
    readonly userId: string;
    readonly invitationId: string;
    /** SHA3-256 of the link token this browser holds, if any. */
    readonly linkDigest: string | null;
    readonly at: string;
    readonly nextId: () => string;
    readonly admitted: Admitted;
  }): Promise<AcceptedInvitation> => {
    requireId(input.userId);
    requireId(input.invitationId);
    return instrumented(eventSink, 'acceptMemberInvitation', () =>
      inTransaction(database, async (tx) => {
        await lockOpenAccount(tx, input.userId);
        const [invitation] = await query(
          tx,
          invitationRow,
          sql`select ${invitationColumns} from member_invitations
            where id=${input.invitationId} for update`,
        );
        if (!invitation) return { kind: 'refused', reason: 'closed' } as const;
        const user = await readUser(tx, input.userId);
        const account = await loadAuthorizationAccount(tx, input.userId);
        const inviterAccount = await loadAuthorizationAccount(
          tx,
          invitation.inviter_user_id,
        );
        const inviter = await readUser(tx, invitation.inviter_user_id);
        if (!user || !account) throw createAppError('AUTHORIZATION');
        const decision = decideInvitationAcceptance({
          invitation: {
            state: invitation.state,
            expiresAt: invitation.expires_at,
            channel: invitation.channel,
            email: invitation.email,
          },
          presented:
            invitation.channel === 'link'
              ? {
                  kind: 'link',
                  digestMatches:
                    input.linkDigest !== null &&
                    invitation.link_digest === input.linkDigest,
                }
              : { kind: 'email' },
          invitee: {
            verified: user.email_verified,
            erased: account.erased,
            restricted: account.restricted,
            state: account.beta?.state ?? null,
            ageBand: account.ageBand,
            verifiedEmail:
              user.email_verified && user.email
                ? normalizeEmail(user.email)
                : null,
          },
          inviterAdmitted:
            inviterAccount !== null &&
            inviter?.username != null &&
            inviter.actor_id !== null &&
            input.admitted(inviterAccount),
          at: input.at,
        });
        if (decision.kind === 'refused') return decision;
        const change = decideBetaAccessChange({
          current: account.beta,
          desired: 'approved',
          expectedRevision: account.beta?.revision ?? 0,
          ageAdmitted: true,
        });
        // The claim rule passed on this fence, so only a waiting account reaches here.
        if (
          change.kind !== 'changed' ||
          !inviter?.username ||
          !inviter.actor_id
        )
          throw createAppError('CONFLICT');
        await writeBetaAccessChange(tx, {
          userId: input.userId,
          change,
          eventId: input.nextId(),
          commandId: null,
          principal: `invitation:${invitation.id}`,
        });
        await run(
          tx,
          sql`update member_invitations set state=${word('accepted')}, accepted_user_id=${input.userId},
              ended_at=now(), email=null, link_digest=null
            where id=${invitation.id}`,
        );
        // Every other open invitation to this person is spent: they joined.
        const address = user.email ? normalizeEmail(user.email) : null;
        const superseded = await query(
          tx,
          z.object({ id: z.string() }),
          sql`update member_invitations set state=${word('superseded')}, ended_at=now()
            where state=${word('pending')} and channel=${channelWord('email')}
              and email=${address}
            returning id`,
        );
        await cancelInvitationMail(
          tx,
          sql.join(
            [invitation.id, ...superseded.map((row) => row.id)].map(
              (id) => sql`${id}`,
            ),
            sql`,`,
          ),
        );
        if (user.actor_id)
          await oweNotifications(tx, {
            kind: 'member_invitation_accepted',
            subject: { member_invitation_id: invitation.id },
            recipients: [
              { userId: invitation.inviter_user_id, about: user.actor_id },
            ],
            at: input.at,
            nextId: input.nextId,
          });
        return {
          kind: 'accepted',
          invitationId: invitation.id,
          inviter: {
            userId: invitation.inviter_user_id,
            actorId: inviter.actor_id,
            username: inviter.username,
          },
          invitee: { username: user.username ?? '' },
          room:
            invitation.room_id !== null && invitation.seat !== null
              ? { roomId: invitation.room_id, seat: invitation.seat }
              : null,
        } as const;
      }),
    );
  },

  /**
   * The owner's counts (LAUNCH-13.6): invitations sent in the last 30 days,
   * how many were accepted and how many of those people reached a first
   * Round; and the same two for every invitation still kept. Counts only.
   */
  memberInvitationSummary: (input: {
    readonly at: string;
  }): Promise<MemberInvitationSummary> =>
    instrumented(eventSink, 'memberInvitationSummary', async () => {
      const [row] = await query(
        database,
        z.object({
          recent: memberInvitationCountsSchema,
          kept: memberInvitationCountsSchema,
        }),
        sql`select ${memberInvitationCountsSql(
          (sentAt) =>
            sql`${sentAt} > ${input.at}::timestamptz - interval '30 days'`,
        )} as recent, ${memberInvitationCountsSql(() => sql`true`)} as kept`,
      );
      const none = { sent: 0, accepted: 0, reachedFirstRound: 0 };
      const recent = row?.recent ?? none;
      const kept = row?.kept ?? none;
      return {
        windowDays: 30,
        recent,
        allTime: {
          accepted: kept.accepted,
          reachedFirstRound: kept.reachedFirstRound,
        },
      };
    }),

  /**
   * Retention: an invitation nobody accepted goes 30 days after it expires.
   * Any mail it still owes is ended first, in the same transaction, so the
   * delete never leaves a live intent without its invitation.
   */
  purgeLapsedMemberInvitations: (batch: RetentionBatch): Promise<number> =>
    instrumented(eventSink, 'purgeLapsedMemberInvitations', () =>
      inTransaction(database, async (tx) => {
        requireRetentionBounds(batch);
        await cancelInvitationMail(
          tx,
          sql`select id from member_invitations
            where state <> ${word('accepted')} and expires_at < ${batch.before}::timestamptz`,
        );
        return deleteExpiredBatch(
          tx,
          {
            table: memberInvitations,
            key: memberInvitations.id,
            at: memberInvitations.expiresAt,
            eligible: sql`${memberInvitations.state} <> ${word('accepted')}`,
          },
          batch,
        );
      }),
    ),
});
