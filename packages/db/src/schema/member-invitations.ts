import { listedWord } from '../lifecycle-sql';
import {
  memberInvitationChannels,
  memberInvitationStates,
} from '@daisy/protocol/member-invitation';
import { seatKinds, type SeatKind } from '@daisy/protocol/seats';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAtColumn, oneOf, timestampColumn } from './columns';
import { rooms } from './rooms';
import { users } from './users';

const pending = listedWord(memberInvitationStates, 'pending');
const accepted = listedWord(memberInvitationStates, 'accepted');
const byEmail = listedWord(memberInvitationChannels, 'email');
const byLink = listedWord(memberInvitationChannels, 'link');

/**
 * A member invitation (LAUNCH-13): one member's offer to bring one person
 * into Daisy through the invite gate, by email (bound to that address) or
 * as a single-use link (only the SHA3-256 digest of its CSPRNG token is
 * stored, cleared when the link is withdrawn or accepted; an expired link's
 * goes with its row). Optionally from a Room the
 * inviter hosts, naming a seat kind. Acceptance admits the accepting account
 * through the gate's one writer, records it, and clears the address: an
 * accepted invitation keeps only who invited whom. Expiry is read from
 * `expires_at`, never stored as a state. An invitation nobody accepted goes
 * 30 days after its expiry, however it ended.
 */
export const memberInvitations = pgTable(
  'member_invitations',
  {
    id: text('id').primaryKey(),
    inviterUserId: text('inviter_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    channel: text('channel')
      .$type<(typeof memberInvitationChannels)[number]>()
      .notNull(),
    /** The normalized address an email invitation is bound to, until it is accepted. */
    email: text('email'),
    /** SHA3-256 of a link invitation's token: cleared when withdrawn or accepted; an expired link's goes with its row. */
    linkDigest: text('link_digest'),
    roomId: text('room_id').references(() => rooms.id, {
      onDelete: 'cascade',
    }),
    seat: text('seat').$type<SeatKind>(),
    state: text('state')
      .$type<(typeof memberInvitationStates)[number]>()
      .notNull(),
    acceptedUserId: text('accepted_user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    expiresAt: timestampColumn('expires_at').notNull(),
    endedAt: timestampColumn('ended_at'),
    createdAt: createdAtColumn(),
  },
  (table) => [
    index('member_invitations_inviter_idx').on(
      table.inviterUserId,
      table.createdAt.desc(),
    ),
    index('member_invitations_email_idx')
      .on(table.email)
      .where(sql`${table.email} is not null`),
    uniqueIndex('member_invitations_link_digest_unique')
      .on(table.linkDigest)
      .where(sql`${table.linkDigest} is not null`),
    /** One account is admitted by at most one invitation: exactly that person. */
    uniqueIndex('member_invitations_accepted_once')
      .on(table.acceptedUserId)
      .where(sql`${table.acceptedUserId} is not null`),
    index('member_invitations_room_idx').on(table.roomId),
    index('member_invitations_created_idx').on(table.createdAt),
    /** The retention sweep deletes unaccepted invitations 30 days after they expire. */
    index('member_invitations_expires_idx')
      .on(table.expiresAt)
      .where(sql`${table.state} <> ${accepted}`),
    check(
      'member_invitations_channel_check',
      oneOf(table.channel, memberInvitationChannels),
    ),
    check(
      'member_invitations_state_check',
      oneOf(table.state, memberInvitationStates),
    ),
    check(
      'member_invitations_seat_check',
      sql`${table.seat} is null or ${oneOf(
        table.seat,
        seatKinds.filter((kind) => kind !== 'moderator'),
      )}`,
    ),
    check(
      'member_invitations_room_seat_check',
      sql`(${table.roomId} is null) = (${table.seat} is null)`,
    ),
    check(
      'member_invitations_email_normalized',
      sql`${table.email} is null or (${table.email} = lower(btrim(${table.email})) and length(${table.email}) between 3 and 320)`,
    ),
    // An email invitation holds its address until it is accepted; a link never has one.
    check(
      'member_invitations_email_check',
      sql`(${table.channel} = ${byEmail} and (${table.email} is not null or ${table.state} = ${accepted})) or (${table.channel} = ${byLink} and ${table.email} is null)`,
    ),
    // A link's digest exists exactly while it can be accepted; an email invitation has none.
    check(
      'member_invitations_link_check',
      sql`(${table.channel} = ${byLink} and (${table.linkDigest} is not null) = (${table.state} = ${pending})) or (${table.channel} = ${byEmail} and ${table.linkDigest} is null)`,
    ),
    check(
      'member_invitations_accepted_check',
      sql`(${table.state} = ${accepted}) = (${table.acceptedUserId} is not null)`,
    ),
    check(
      'member_invitations_ended_check',
      sql`(${table.state} = ${pending}) = (${table.endedAt} is null)`,
    ),
    check(
      'member_invitations_not_self',
      sql`${table.acceptedUserId} is null or ${table.acceptedUserId} <> ${table.inviterUserId}`,
    ),
    check(
      'member_invitations_expiry_check',
      sql`isfinite(${table.expiresAt}) and ${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);
