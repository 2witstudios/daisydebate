import { listedWord, listedWords } from '../lifecycle-sql';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text } from 'drizzle-orm/pg-core';
import {
  mailJobChecks,
  mailJobColumns,
  oneOf,
  timestampColumn,
  mailJobStates,
} from './columns';
import { users } from './users';
import { betaPreapprovals } from './beta-preapprovals';
import { clubSeatInvitations } from './club-seats';
import { memberInvitations } from './member-invitations';

export const mailIntentPurposes = [
  'beta-invitation',
  'beta-approved',
  'beta-requests-digest',
  'club-seat-invitation',
  'member-invitation',
] as const;
export const mailIntentErrorCodes = [
  'delivery',
  'delivery-unknown',
  'suppressed',
  'recipient-gone',
  'unconfigured',
  'not-owed',
] as const;

/**
 * Durable mail to send (ADR 0075): written in the transaction that decides
 * the mail is owed, sent later by the web mail worker under a lease. It
 * never stores an address or body; the recipient is resolved at send time,
 * so an erased account's intent is cancelled, not delivered. `id` is the
 * provider idempotency key, so a send retried after a crash is not doubled.
 */
export const mailIntents = pgTable(
  'mail_intents',
  {
    id: text('id').primaryKey(),
    purpose: text('purpose')
      .$type<(typeof mailIntentPurposes)[number]>()
      .notNull(),
    recipientUserId: text('recipient_user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    preapprovalId: text('preapproval_id').references(
      () => betaPreapprovals.id,
      { onDelete: 'set null' },
    ),
    /** The seat invitation this mail offers (ADR 0148); the address is read at send time. */
    clubSeatInvitationId: text('club_seat_invitation_id').references(
      () => clubSeatInvitations.id,
      { onDelete: 'set null' },
    ),
    /** The member invitation this mail carries (LAUNCH-13); the address is read at send time. */
    memberInvitationId: text('member_invitation_id').references(
      () => memberInvitations.id,
      { onDelete: 'set null' },
    ),
    dedupeKey: text('dedupe_key').notNull().unique(),
    /** A digest's UTC window start: the accounts it counts joined in this window. */
    windowStart: timestampColumn('window_start'),
    ...mailJobColumns<typeof mailIntentErrorCodes>(),
  },
  (table) => [
    check(
      'mail_intents_purpose_check',
      oneOf(table.purpose, mailIntentPurposes),
    ),
    check(
      'mail_intents_preapproval_recipient_check',
      sql`(${table.purpose} = ${listedWord(mailIntentPurposes, 'beta-invitation')} and (${table.preapprovalId} is not null or ${table.state} in ${listedWords(mailJobStates, ['sent', 'failed', 'cancelled'])})) or (${table.purpose} <> ${listedWord(mailIntentPurposes, 'beta-invitation')} and ${table.preapprovalId} is null)`,
    ),
    check(
      'mail_intents_club_invitation_check',
      sql`(${table.purpose} = ${listedWord(mailIntentPurposes, 'club-seat-invitation')} and (${table.clubSeatInvitationId} is not null or ${table.state} in ${listedWords(mailJobStates, ['sent', 'failed', 'cancelled'])})) or (${table.purpose} <> ${listedWord(mailIntentPurposes, 'club-seat-invitation')} and ${table.clubSeatInvitationId} is null)`,
    ),
    index('mail_intents_club_invitation_idx').on(table.clubSeatInvitationId),
    check(
      'mail_intents_member_invitation_check',
      sql`(${table.purpose} = ${listedWord(mailIntentPurposes, 'member-invitation')} and (${table.memberInvitationId} is not null or ${table.state} in ${listedWords(mailJobStates, ['sent', 'failed', 'cancelled'])})) or (${table.purpose} <> ${listedWord(mailIntentPurposes, 'member-invitation')} and ${table.memberInvitationId} is null)`,
    ),
    index('mail_intents_member_invitation_idx').on(table.memberInvitationId),
    /** A club's daily invitation-mail count reads one purpose's recent rows (ADR 0148). */
    index('mail_intents_purpose_created_idx').on(
      table.purpose,
      table.createdAt,
    ),
    check(
      'mail_intents_recipient_check',
      sql`(${table.purpose} = ${listedWord(mailIntentPurposes, 'beta-approved')}) = (${table.recipientUserId} is not null)`,
    ),
    check(
      'mail_intents_window_check',
      sql`(${table.purpose} = ${listedWord(mailIntentPurposes, 'beta-requests-digest')}) = (${table.windowStart} is not null)`,
    ),
    ...mailJobChecks('mail_intents', table, mailIntentErrorCodes),
    index('mail_intents_preapproval_idx').on(table.preapprovalId),
    index('mail_intents_due_idx').on(table.state, table.nextAttemptAt),
    index('mail_intents_recipient_idx').on(table.recipientUserId),
    index('mail_intents_completed_idx').on(table.completedAt),
  ],
);
