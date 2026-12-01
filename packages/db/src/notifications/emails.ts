import { createAppError } from '@daisy/errors';
import {
  emailWaitOf,
  isEmailedNotificationKind,
  notificationKinds,
  isTournamentNotificationKind,
  type EmailedNotificationKind,
  type NotificationEmailWait,
} from '@daisy/protocol/notifications';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { instrumented, type DatabaseEventSink } from '../instrumented';
import {
  mailQueue,
  retriedOnceIfQueuedMeanwhile,
  type MailJobClaimInput,
  type MailJobOutcome,
} from '../mail-queue';
import { query, run } from '../raw-rows';
import { deleteExpiredBatch, type RetentionBatch } from '../retention';
import {
  notificationEmails,
  type notificationEmailErrorCodes,
} from '../schema/notifications';
import { scopeTransaction } from '../tenant-scope';
import { inTransaction, type Tx, type TxSource } from '../tx';
import { readInboxRows, type InboxRow } from './inbox';
import { wants } from './preferences';
import { emailsMember } from './presentation';
import { notificationStands, tournamentStanding } from './standing';
import {
  standingTournamentNotifications,
  type TournamentInboxAccess,
} from './tournament-inbox';

const MINUTE_MS = 60_000;

/**
 * How long each wait holds an email after its moment (LAUNCH-11): the time
 * a member who comes back has to see it in Daisy first.
 */
const notificationEmailWaitMs: Readonly<Record<NotificationEmailWait, number>> =
  {
    'at-once': 0,
    quiet: 15 * MINUTE_MS,
    'next-day': 24 * 60 * MINUTE_MS,
  };

/**
 * A notification brought back while its email waits pushes the email back,
 * but never past this long after its wait from when it was first owed (the
 * digest's hour, ADR 0144), so a row that keeps coming back is still told.
 */
const LONGEST_PUSH_BACK_MS = 60 * MINUTE_MS;

export type NotificationEmailClaim = {
  readonly id: string;
  /** Attempts including this one. */
  readonly attempts: number;
  /** The lease holder's bearer token; only its SHA3 digest is stored. */
  readonly token: string;
};

type ErrorCode = (typeof notificationEmailErrorCodes)[number];

/** An inbox row of a kind that is emailed. */
type EmailedRow = InboxRow & { readonly kind: EmailedNotificationKind };

/** What a claimed email should say right now; read fresh at send time. */
export type NotificationEmailDelivery =
  | {
      readonly kind: 'send';
      readonly to: string;
      readonly userId: string;
      /** The member's actor: an email waits while they are online. */
      readonly actorId: string;
      /** The one notification, unread, still standing and still wanted by email. */
      readonly item: EmailedRow;
    }
  /** Nothing to send; the job ends cancelled with this reason. */
  | {
      readonly kind: 'cancel';
      readonly errorCode: Extract<ErrorCode, 'recipient-gone' | 'not-owed'>;
    };

export type NotificationEmailOutcome = MailJobOutcome<ErrorCode>;

/** Any lapsed lease may have reached the provider. */
const queue = mailQueue(notificationEmails, { unknownAfterLapse: sql`true` });

const claimRow = z.object({
  id: z.string(),
  attempts: z.coerce.number().int().positive(),
});

const emailedRow = (row: InboxRow): row is EmailedRow =>
  isEmailedNotificationKind(row.kind);

/**
 * Owes one email about each just-written or brought-back notification of an
 * emailed kind, in the producer's transaction (LAUNCH-11): due after its
 * kind's wait from `at`. A row with an email still queued pushes that one
 * back instead, so it stays one email: never earlier than it already waits
 * (a postpone or a backoff stands), and by a resurface never more than an
 * hour past its first due time. A member who turned this kind's email
 * off, or all email, is owed none; both are asked again at send.
 */
export async function oweNotificationEmails(
  tx: Tx,
  owed: {
    readonly kind: EmailedNotificationKind;
    readonly rows: readonly { readonly id: string; readonly userId: string }[];
    readonly at: string;
    readonly nextId: () => string;
  },
): Promise<void> {
  if (owed.rows.length === 0) return;
  const jobs = JSON.stringify(
    owed.rows.map((row) => ({
      id: owed.nextId(),
      notification_id: row.id,
      user_id: row.userId,
    })),
  );
  const wait = notificationEmailWaitMs[emailWaitOf(owed.kind)];
  const due = sql`${owed.at}::timestamptz+${wait}*interval '1 millisecond'`;
  await run(
    tx,
    sql`insert into notification_emails(id,user_id,notification_id,state,attempts,next_attempt_at,created_at)
      select j.id,j.user_id,j.notification_id,'queued',0,${due},${owed.at}::timestamptz
      from jsonb_to_recordset(${jobs}::text::jsonb) as j(id text,notification_id text,user_id text)
      where ${wants(owed.kind, 'email', sql`j.user_id`)} and ${emailsMember(sql`j.user_id`)}
      on conflict (notification_id) where state='queued' do update
        set next_attempt_at=greatest(notification_emails.next_attempt_at,least(
          excluded.next_attempt_at,
          notification_emails.created_at+${wait + LONGEST_PUSH_BACK_MS}*interval '1 millisecond'))`,
  );
}

/**
 * The notification email queue's store (LAUNCH-11). Claims take due jobs and
 * lapsed leases with `FOR UPDATE SKIP LOCKED`, so several web instances never
 * hold one job at once; only the current lease holder may settle it.
 * Provider calls happen outside any transaction.
 */
export function notificationEmailOperations({
  database,
  eventSink,
}: {
  readonly database: TxSource;
  readonly eventSink?: DatabaseEventSink | undefined;
}) {
  return {
    claimNotificationEmails: (
      input: MailJobClaimInput,
    ): Promise<readonly NotificationEmailClaim[]> =>
      instrumented(eventSink, 'claimNotificationEmails', async () =>
        (
          await queue.claimDue(database, input, sql`id, attempts`, claimRow)
        ).map(({ row, token }) => ({ ...row, token })),
      ),
    /**
     * Reads what a claimed email should say now: its notification, while it
     * is unread, still stands and is still wanted by email. A tournament
     * kind stands by Tab's own read under the ordinary lobby read fences
     * (`canReadTournament`), as in the inbox. It is cancelled when the member
     * is gone or unverified, stopped all email, or the moment has passed.
     */
    readNotificationEmailDelivery: (
      id: string,
      access: { readonly canReadTournament: TournamentInboxAccess },
    ): Promise<NotificationEmailDelivery> =>
      instrumented(eventSink, 'readNotificationEmailDelivery', async () => {
        const [member] = await query(
          database,
          z.object({
            notification_id: z.string().nullable(),
            user_id: z.string(),
            kind: z.enum(notificationKinds).nullable(),
            actor_id: z.string().nullable(),
            email: z.string().nullable(),
            verified: z.boolean().nullable(),
            emails: z.boolean(),
          }),
          sql`select e.notification_id,e.user_id,n.kind,a.id as actor_id,u.email,
              u.email_verified as verified,${emailsMember(sql`e.user_id`)} as emails
            from notification_emails e
            left join notifications n on n.id=e.notification_id
            left join users u on u.id=e.user_id and u.deleted_at is null
            left join actors a on a.user_id=u.id
            where e.id=${id}`,
        );
        if (!member) throw createAppError('NOT_FOUND');
        if (!member.email || !member.verified || !member.actor_id)
          return { kind: 'cancel', errorCode: 'recipient-gone' };
        // The notification is gone (its subject was deleted): nothing to say.
        if (
          !member.emails ||
          member.notification_id === null ||
          member.kind === null ||
          !isEmailedNotificationKind(member.kind)
        )
          return { kind: 'cancel', errorCode: 'not-owed' };
        const notificationId = member.notification_id;
        // Tab's rows stand by Tab's own read (NTF-15).
        const tournament = isTournamentNotificationKind(member.kind)
          ? await standingTournamentNotifications(database, {
              userId: member.user_id,
              canReadTournament: access.canReadTournament,
              unreadOnly: true,
            })
          : new Map();
        const [item] = await inTransaction(database, async (tx) => {
          await scopeTransaction(tx, { subjectUserId: member.user_id });
          return readInboxRows(tx, {
            where: sql`n.id=${notificationId} and n.user_id=${member.user_id}
              and n.read_at is null
              and ${notificationStands(sql`clock_timestamp()`, tournamentStanding(tournament.keys()))}
              and ${wants(sql`n.kind`, 'email', sql`n.user_id`)}`,
            limit: 1,
            tournament,
          });
        });
        return item && emailedRow(item)
          ? {
              kind: 'send',
              to: member.email,
              userId: member.user_id,
              actorId: member.actor_id,
              item,
            }
          : { kind: 'cancel', errorCode: 'not-owed' };
      }),
    /**
     * What this member's notification emails have spent of the daily
     * away-mail ceiling since `since` (LAUNCH-11): sent (a send that may
     * have reached the provider included), and held now by another worker.
     * A sent job counts even after its notification is gone.
     */
    countNotificationEmailsSpent: (input: {
      readonly userId: string;
      readonly since: string;
      readonly except: readonly string[];
    }): Promise<{ readonly sent: number; readonly held: number }> =>
      instrumented(eventSink, 'countNotificationEmailsSpent', () =>
        queue.countSpent(database, input),
      ),
    /** False when the lease lapsed and another worker may now hold the job. */
    settleNotificationEmail: (input: {
      readonly id: string;
      readonly token: string;
      readonly outcome: NotificationEmailOutcome;
    }): Promise<boolean> =>
      instrumented(eventSink, 'settleNotificationEmail', () =>
        queue.settle(database, input),
      ),
    /**
     * Waits again: its member is in Daisy and sees it there. When the
     * notification came back meanwhile and owed another email, this one ends
     * and that one stands, so a notification still has at most one queued.
     * False when the lease lapsed.
     */
    postponeNotificationEmail: (input: {
      readonly id: string;
      readonly token: string;
      readonly until: string;
    }): Promise<boolean> =>
      instrumented(eventSink, 'postponeNotificationEmail', () =>
        // A job owed while this one was held can take the one queued place
        // first; the second attempt then sees it and ends this one.
        retriedOnceIfQueuedMeanwhile(() =>
          inTransaction(database, async (tx) => {
            const [next] = await query(
              tx,
              z.object({ id: z.string() }),
              sql`select q.id from notification_emails q
                join notification_emails e on e.notification_id=q.notification_id and e.id=${input.id}
                where q.state='queued' for update of q`,
            );
            return next
              ? queue.settle(tx, {
                  id: input.id,
                  token: input.token,
                  outcome: { kind: 'cancelled', errorCode: 'not-owed' },
                })
              : queue.postpone(tx, input);
          }),
        ),
      ),
    /** Terminal jobs only, 30 days after they ended: a live job has no `completed_at`. */
    purgeExpiredNotificationEmails: (batch: RetentionBatch) =>
      instrumented(eventSink, 'purgeExpiredNotificationEmails', () =>
        deleteExpiredBatch(
          database,
          {
            table: notificationEmails,
            key: notificationEmails.id,
            at: notificationEmails.completedAt,
          },
          batch,
        ),
      ),
  };
}
