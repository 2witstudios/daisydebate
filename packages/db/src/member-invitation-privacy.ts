import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { normalizedEmailSql } from './email-identity';
import type { PrivacyAdopter } from './privacy/contracts';
import { exportRows, query, run } from './raw-rows';
import { listedWord } from './lifecycle-sql';
import { memberInvitationStates } from '@daisy/protocol/member-invitation';

const word = (state: (typeof memberInvitationStates)[number]) =>
  listedWord(memberInvitationStates, state);

/** The subject's address, only once verified: an unverified one is not theirs to read or erase. */
const subjectEmail = (userId: string) =>
  sql`(select ${normalizedEmailSql(sql`email`)} from users where id = ${userId} and email_verified)`;

/** The subject's invitations: those they sent, the one they accepted, and those to their address. */
const subjectInvitations = (userId: string) =>
  sql`(inviter_user_id = ${userId} or accepted_user_id = ${userId}
    or (email is not null and email = ${subjectEmail(userId)}))`;

/**
 * An invitation the subject sent whose person joined through another
 * member's: they read it as waiting (ADR 0962 §5), so their export does too,
 * pending with no end, exactly like one whose address joined any other way.
 */
const inviterSeesAsWaiting = (userId: string) =>
  sql`(state = ${word('superseded')} and inviter_user_id = ${userId}
    and (email is null or email is distinct from ${subjectEmail(userId)}))`;

/**
 * Member invitations (LAUNCH-13). Erasure deletes every invitation the
 * subject sent, the one that admitted them, and any addressed to their email,
 * with the mail still owed for them (their notifications go with the rows);
 * it runs before the address is cleared. Export returns the same rows.
 */
export const memberInvitationPrivacyAdopter: PrivacyAdopter = {
  id: 'member-invitations',
  phase: 'before-auth',
  erase: async (tx, subject) => {
    await run(
      tx,
      sql`update mail_intents set state='cancelled', last_error_code='recipient-gone',
          completed_at=clock_timestamp(), lease_token_digest=null, lease_expires_at=null
        where state in ('queued', 'leased') and member_invitation_id in (
          select id from member_invitations where ${subjectInvitations(subject.userId)})`,
    );
    await run(
      tx,
      sql`delete from member_invitations where ${subjectInvitations(subject.userId)}`,
    );
  },
  export: async (tx, subject) => {
    const rows = await query(
      tx,
      z.object({
        id: z.string(),
        sent_by_you: z.boolean(),
        accepted_by_you: z.boolean(),
        channel: z.string(),
        email: z.string().nullable(),
        room_id: z.string().nullable(),
        seat: z.string().nullable(),
        state: z.string(),
        created_at: z.string(),
        expires_at: z.string(),
        ended_at: z.string().nullable(),
      }),
      sql`select id, inviter_user_id = ${subject.userId} as sent_by_you,
          coalesce(accepted_user_id = ${subject.userId}, false) as accepted_by_you,
          channel, email, room_id, seat,
          case when ${inviterSeesAsWaiting(subject.userId)} then ${word('pending')} else state end as state,
          to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
          to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at,
          case when ${inviterSeesAsWaiting(subject.userId)} then null
            else to_char(ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end as ended_at
        from member_invitations where ${subjectInvitations(subject.userId)}
        order by created_at, id`,
    );
    return { member_invitations: exportRows(rows) };
  },
};
