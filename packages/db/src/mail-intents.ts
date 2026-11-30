import { organizationKinds } from '@daisy/protocol/lobby';
import { listedWord, listedWords } from './lifecycle-sql';
import { mailJobStates } from './schema/columns';
import { betaAccessStates } from '@daisy/protocol/beta-access';
import type { PreapprovalAccountEligibility } from '@daisy/protocol/beta-preapproval';
import { normalizedEmailSql } from './email-identity';
import { accountIsAdult } from './account-age';
import {
  MEMBER_INVITATION_ADDRESS_WINDOW_MS,
  memberInvitationStates,
} from '@daisy/protocol/member-invitation';
import { loadAuthorizationAccount } from './authorization';
import { createAppError } from '@daisy/errors';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { DIGEST_WINDOW } from './beta-access';
import { instrumented, type DatabaseEventSink } from './instrumented';
import { mailIntentQueue } from './mail-intent-queue';
import { scopeTransaction } from './tenant-scope';
import type { MailJobClaimInput, MailJobOutcome } from './mail-queue';
import { deleteExpiredBatch, type RetentionBatch } from './retention';
import {
  mailIntentErrorCodes,
  mailIntents,
  mailIntentPurposes,
} from './schema/mail-intents';
import { inTransaction, type TxSource } from './tx';
import { run, query } from './raw-rows';

export type MailIntentClaim = {
  readonly id: string;
  readonly purpose: (typeof mailIntentPurposes)[number];
  /** Attempts including this one. */
  readonly attempts: number;
  /** The lease holder's bearer token; only its SHA3 digest is stored. */
  readonly token: string;
};

/** Fresh delivery input; Beta eligibility reads are chosen by the application. */
export type MailIntentRead =
  | {
      readonly kind: 'beta-invitation';
      readonly sendBefore: string;
      readonly readGrant: () => Promise<{
        readonly email: string;
        readonly claimed: {
          readonly userId: string;
          readonly identity: Pick<
            PreapprovalAccountEligibility,
            'verified' | 'emailMatches' | 'erased' | 'state'
          >;
        } | null;
      } | null>;
      readonly readAccount: (
        userId: string,
      ) => Promise<Pick<
        PreapprovalAccountEligibility,
        'erased' | 'restricted' | 'state' | 'ageBand'
      > | null>;
      readonly readVerifiedAccounts: (
        email: string,
      ) => Promise<readonly string[]>;
    }
  | {
      readonly kind: 'beta-approved';
      readonly recipient: {
        readonly email: string | null;
        readonly username: string | null;
        readonly state: string | null;
      } | null;
    }
  | {
      /** A Club seat offer (ADR 0148): the link names the invitation; the verified address accepts it. */
      readonly kind: 'club-invitation';
      readonly closed: boolean;
      /** The original transaction now(), normalized to UTC microsecond precision. */
      readonly observedAt: string;
      readonly to: string;
      readonly clubName: string;
      readonly manager: string;
      readonly organizationId: string;
      readonly invitationId: string;
      readonly expiresAt: string;
    }
  | {
      /**
       * A member's invitation (LAUNCH-13): the address it is bound to, who
       * sent it, and the facts its send decides on. Nothing about the
       * address's accounts reaches the inviter.
       */
      readonly kind: 'member-invitation';
      readonly sendBefore: string;
      /** The invitation is pending and before its expiry, read at send. */
      readonly open: boolean;
      readonly to: string;
      /** The inviter's public username, or null once they are gone or unnamed. */
      readonly inviter: string | null;
      /** The inviter's authorization facts, for the app's participant rule. */
      readonly inviterAccount: Awaited<
        ReturnType<typeof loadAuthorizationAccount>
      >;
      /** Whether the inviter's durable age record says adult (DEC-560). */
      readonly inviterAdult: boolean;
      /** The live verified accounts at this address: their gate state and restriction. */
      readonly addressAccounts: readonly {
        readonly state: string | null;
        readonly restricted: boolean;
      }[];
      /** Another member invitation email reached this address within a day. */
      readonly addressMailedRecently: boolean;
      /** Another invitation email to this address was claimed first and is being decided now. */
      readonly addressBusy: boolean;
    }
  | {
      readonly kind: 'owner-digest';
      /** Accounts that joined in the digest's window and still wait. */
      readonly newRequests: number;
      /** Every account still waiting. */
      readonly waiting: number;
    }
  /** The recipient was erased or lost their address. */
  | { readonly kind: 'recipient-gone' }
  /** The mail is no longer owed: access was revoked, or nobody new waits. */
  | { readonly kind: 'not-owed' };

export type MailIntentOutcome = MailJobOutcome<
  (typeof mailIntentErrorCodes)[number]
>;

const claimRow = z.object({
  id: z.string(),
  purpose: z.enum(mailIntentPurposes),
  attempts: z.coerce.number().int().positive(),
});
const memberRow = z.object({
  email: z.string().nullable(),
  username: z.string().nullable(),
  state: z.enum(betaAccessStates).nullable(),
});
const digestRow = z.object({
  new_requests: z.coerce.number().int().nonnegative(),
  waiting: z.coerce.number().int().nonnegative(),
});

/**
 * The durable mail queue's store (ADR 0075). Claims take due intents and
 * lapsed leases with `FOR UPDATE SKIP LOCKED`, so several web instances
 * never hold one intent at once; only the current lease holder may settle
 * it. Provider calls happen outside any transaction.
 */
export function mailIntentOperations({
  database,
  eventSink,
}: {
  readonly database: TxSource;
  readonly eventSink: DatabaseEventSink | undefined;
}) {
  return {
    claimMailIntents: (
      input: MailJobClaimInput,
    ): Promise<readonly MailIntentClaim[]> =>
      instrumented(eventSink, 'claimMailIntents', async () =>
        (
          await mailIntentQueue.claimDue(
            database,
            input,
            sql`id, purpose, attempts`,
            claimRow,
          )
        ).map(({ row, token }) => ({ ...row, token })),
      ),
    /** Puts a held intent back until `until`, spending no attempt: its holder chose to wait. */
    postponeMailIntent: (input: {
      readonly id: string;
      readonly token: string;
      readonly until: string;
    }): Promise<boolean> =>
      instrumented(eventSink, 'postponeMailIntent', () =>
        inTransaction(database, (tx) => mailIntentQueue.postpone(tx, input)),
      ),
    readMailIntentDelivery: (id: string): Promise<MailIntentRead> =>
      instrumented(eventSink, 'readMailIntentDelivery', async () => {
        // A digest counts its own window, which retries never move.
        const [intent] = await query(
          database,
          z.object({
            purpose: z.string(),
            invitation_deadline: z.string(),
            state: z.enum(mailJobStates),
            preapproval_id: z.string().nullable(),
            recipient_user_id: z.string().nullable(),
            window_start: z.date().nullable(),
            dedupe_key: z.string(),
            club_seat_invitation_id: z.string().nullable(),
            member_invitation_id: z.string().nullable(),
          }),
          sql`select purpose, recipient_user_id, preapproval_id, state, window_start, dedupe_key, club_seat_invitation_id, member_invitation_id,
            to_char((created_at + interval '23 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as invitation_deadline
          from mail_intents where id = ${id}`,
        );
        if (!intent) throw createAppError('NOT_FOUND');
        if (intent.purpose === 'club-seat-invitation')
          return clubSeatInvitationDelivery(database, intent);
        if (intent.purpose === 'member-invitation')
          return memberInvitationDelivery(database, {
            id,
            state: intent.state,
            invitationId: intent.member_invitation_id,
            sendBefore: intent.invitation_deadline,
          });
        if (intent.purpose === 'beta-invitation') {
          if (intent.state !== 'leased') return { kind: 'not-owed' };
          // These are independent fresh reads, as before; no new transaction or lease
          // is introduced across application eligibility or the provider call.
          return {
            kind: 'beta-invitation',
            sendBefore: intent.invitation_deadline,
            readGrant: () =>
              instrumented(eventSink, 'readMailIntentDelivery', async () => {
                const [grant] = await query(
                  database,
                  z.object({
                    email: z.string(),
                    claimed_user_id: z.string().nullable(),
                    erased: z.boolean(),
                    verified: z.boolean().nullable(),
                    email_matches: z.boolean().nullable(),
                    state: z.enum(betaAccessStates).nullable(),
                  }),
                  sql`select p.email, p.claimed_user_id,
                u.deleted_at is not null as erased, u.email_verified as verified,
                ${normalizedEmailSql(sql`u.email`)} = p.email as email_matches, b.state
                from beta_preapprovals p left join users u on u.id=p.claimed_user_id
                left join account_beta_access b on b.user_id=p.claimed_user_id
                where p.id=${intent.preapproval_id}`,
                );
                return grant
                  ? {
                      email: grant.email,
                      claimed: grant.claimed_user_id
                        ? {
                            userId: grant.claimed_user_id,
                            identity: {
                              erased: grant.erased,
                              verified: grant.verified ?? false,
                              emailMatches: grant.email_matches ?? false,
                              state: grant.state,
                            },
                          }
                        : null,
                    }
                  : null;
              }),
            readAccount: (userId) =>
              instrumented(eventSink, 'readMailIntentDelivery', async () => {
                const fact = await loadAuthorizationAccount(database, userId);
                return fact
                  ? {
                      erased: fact.erased,
                      restricted: fact.restricted,
                      state: fact.beta?.state ?? null,
                      ageBand: fact.ageBand,
                    }
                  : null;
              }),
            readVerifiedAccounts: (email) =>
              instrumented(eventSink, 'readMailIntentDelivery', async () => {
                const accounts = await query(
                  database,
                  z.object({ id: z.string() }),
                  sql`select id from users where ${normalizedEmailSql(sql`email`)}=${email} and email_verified`,
                );
                return accounts.map((account) => account.id);
              }),
          };
        }
        if (intent.purpose === 'beta-approved') {
          const [row] = await query(
            database,
            memberRow,
            sql`select u.email, u.username, b.state
            from users u left join account_beta_access b on b.user_id = u.id
            where u.id = ${intent.recipient_user_id} and u.deleted_at is null`,
          );
          return { kind: 'beta-approved', recipient: row ?? null };
        }
        const [row] = await query(
          database,
          digestRow,
          sql`select
            count(*) filter (where requested_at >= ${intent.window_start}
              and requested_at < ${intent.window_start}::timestamptz + ${DIGEST_WINDOW}) as new_requests,
            count(*) as waiting
          from account_beta_access where state = ${listedWord(betaAccessStates, 'pending')}`,
        );
        if (!row)
          throw createAppError('INVARIANT', 'Digest counts are missing');
        return {
          kind: 'owner-digest',
          newRequests: row.new_requests,
          waiting: row.waiting,
        };
      }),
    /** False when the lease lapsed and another worker may now hold the intent. */
    settleMailIntent: (input: {
      readonly id: string;
      readonly token: string;
      readonly outcome: MailIntentOutcome;
    }): Promise<boolean> =>
      instrumented(eventSink, 'settleMailIntent', () =>
        mailIntentQueue.settle(database, input),
      ),
    /**
     * Lapsed Club seat invitations (ADR 0148) hold an invitee's address and
     * nothing else; they go 30 days after they lapse. Each club is reached
     * under its own scope, a page of clubs at a time.
     */
    purgeLapsedClubSeatInvitations: (batch: RetentionBatch) =>
      instrumented(eventSink, 'purgeLapsedClubSeatInvitations', async () => {
        let deleted = 0;
        let after = '';
        for (;;) {
          const clubs = await query(
            database,
            z.object({ id: z.string() }),
            sql`select id from organizations
            where kind in ${listedWords(organizationKinds, ['school', 'family'])} and id > ${after}
            order by id limit 100`,
          );
          for (const club of clubs) {
            if (deleted >= batch.limit) return deleted;
            deleted += await inTransaction(database, async (tx) => {
              await scopeTransaction(tx, { organizationId: club.id });
              await run(
                tx,
                sql`update mail_intents set state='cancelled', last_error_code='not-owed',
                  completed_at=clock_timestamp(), lease_token_digest=null, lease_expires_at=null
                where state in ('queued', 'leased') and club_seat_invitation_id in (
                  select id from club_seat_invitations where organization_id=${club.id}
                    and expires_at < ${batch.before}::timestamptz)`,
              );
              const rows = await query(
                tx,
                z.object({ id: z.string() }),
                sql`delete from club_seat_invitations
                where organization_id=${club.id} and id in (
                  select id from club_seat_invitations where organization_id=${club.id}
                    and expires_at < ${batch.before}::timestamptz
                  order by expires_at limit ${batch.limit - deleted})
                returning id`,
              );
              return rows.length;
            });
          }
          if (clubs.length < 100) return deleted;
          after = clubs[clubs.length - 1]!.id;
        }
      }),
    /** Terminal intents only: a queued or leased intent has no `completed_at`. */
    purgeExpiredMailIntents: (batch: RetentionBatch) =>
      instrumented(eventSink, 'purgeExpiredMailIntents', () =>
        deleteExpiredBatch(
          database,
          {
            table: mailIntents,
            key: mailIntents.id,
            at: mailIntents.completedAt,
          },
          batch,
        ),
      ),
  };
}

/**
 * A member invitation's mail facts, read at send time (LAUNCH-13). The
 * application decides on them; this read only gathers.
 */
async function memberInvitationDelivery(
  database: TxSource,
  intent: {
    readonly id: string;
    readonly state: string;
    readonly invitationId: string | null;
    readonly sendBefore: string;
  },
): Promise<MailIntentRead> {
  if (intent.state !== 'leased' || intent.invitationId === null)
    return { kind: 'not-owed' };
  const [row] = await query(
    database,
    z.object({
      email: z.string().nullable(),
      open: z.boolean(),
      inviter_user_id: z.string(),
      inviter: z.string().nullable(),
      inviter_adult: z.boolean(),
      mailed_recently: z.boolean(),
      address_busy: z.boolean(),
    }),
    sql`select mi.email,
        (mi.state=${listedWord(memberInvitationStates, 'pending')} and mi.expires_at > now()) as open,
        mi.inviter_user_id, iu.username as inviter, ${accountIsAdult(sql`mi.inviter_user_id`)} as inviter_adult,
        exists(select 1 from mail_intents other join member_invitations oi on oi.id=other.member_invitation_id
          where other.id <> ${intent.id} and oi.email=mi.email
            -- Sent, or perhaps sent (a provider reply lost, however it ended or
            -- while it waits to retry), in the window. One that ended counts from
            -- its end, at or after its last attempt; one not ended yet was
            -- attempted no later than now (ISSUE-1592).
            and (other.state=${listedWord(mailJobStates, 'sent')}
              or other.last_error_code=${listedWord(mailIntentErrorCodes, 'delivery-unknown')})
            and coalesce(other.completed_at, clock_timestamp())
              > now() - (${MEMBER_INVITATION_ADDRESS_WINDOW_MS} * interval '1 millisecond')
        ) as mailed_recently,
        -- Claimed before this one and still held, live: the earlier claim
        -- decides first, whatever order the reads run in.
        exists(select 1 from mail_intents other join member_invitations oi on oi.id=other.member_invitation_id
          where other.id <> ${intent.id} and oi.email=mi.email
            and other.state=${listedWord(mailJobStates, 'leased')}
            and other.lease_expires_at > clock_timestamp()
            and (other.lease_expires_at, other.id) < (mine.lease_expires_at, mine.id)
        ) as address_busy
      from member_invitations mi
      join mail_intents mine on mine.id=${intent.id}
      left join users iu on iu.id=mi.inviter_user_id and iu.deleted_at is null
      where mi.id=${intent.invitationId}`,
  );
  if (!row?.email) return { kind: 'not-owed' };
  const verified = await query(
    database,
    z.object({ id: z.string() }),
    sql`select id from users where ${normalizedEmailSql(sql`email`)}=${row.email}
      and email_verified and deleted_at is null`,
  );
  const addressAccounts = [];
  for (const { id } of verified) {
    const fact = await loadAuthorizationAccount(database, id);
    if (fact)
      addressAccounts.push({
        state: fact.beta?.state ?? null,
        restricted: fact.restricted,
      });
  }
  return {
    kind: 'member-invitation',
    sendBefore: intent.sendBefore,
    open: row.open,
    to: row.email,
    inviter: row.inviter,
    inviterAccount: await loadAuthorizationAccount(
      database,
      row.inviter_user_id,
    ),
    inviterAdult: row.inviter_adult,
    addressAccounts,
    addressMailedRecently: row.mailed_recently,
    addressBusy: row.address_busy,
  };
}

const clubInvitationKey =
  /^club-seat-invitation:([a-z0-9]{24,32}):([a-z0-9]{24,32}):[a-z0-9]{24,32}$/;

/**
 * The address and club a seat invitation mail names, read at send time under
 * the club's scope (the dedupe key carries the club). The application owns
 * open/expiry eligibility; storage retains lease and invitation binding.
 */
async function clubSeatInvitationDelivery(
  database: TxSource,
  intent: {
    readonly state: string;
    readonly dedupe_key: string;
    readonly club_seat_invitation_id: string | null;
  },
): Promise<MailIntentRead> {
  const [, organizationId, invitationId] =
    clubInvitationKey.exec(intent.dedupe_key) ?? [];
  if (
    intent.state !== 'leased' ||
    organizationId === undefined ||
    invitationId === undefined ||
    invitationId !== intent.club_seat_invitation_id
  )
    return { kind: 'not-owed' };
  return inTransaction(database, async (tx) => {
    await scopeTransaction(tx, { organizationId });
    const [row] = await query(
      tx,
      z.object({
        email: z.string(),
        expires_at: z.string(),
        observed_at: z.string(),
        closed: z.boolean(),
        name: z.string(),
        manager: z.string(),
      }),
      sql`select i.email,
        to_char(i.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as expires_at,
        to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as observed_at,
        o.closed_at is not null as closed, o.name,
        coalesce(nullif(u.name, ''), u.username, 'Your club') as manager
      from club_seat_invitations i
      join organizations o on o.id = i.organization_id
      left join users u on u.id = o.owner_user_id
      where i.organization_id = ${organizationId} and i.id = ${invitationId}`,
    );
    if (!row) return { kind: 'not-owed' } as const;
    return {
      kind: 'club-invitation',
      closed: row.closed,
      observedAt: row.observed_at,
      to: row.email,
      clubName: row.name,
      manager: row.manager,
      organizationId,
      invitationId,
      expiresAt: row.expires_at,
    } as const;
  });
}
