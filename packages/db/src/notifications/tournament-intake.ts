import { entryStatuses, tournamentJudgeStatuses } from '@daisy/protocol/lobby';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { listedWord } from '../lifecycle-sql';
import { query } from '../raw-rows';
import type { Tx } from '../tx';
import { oweNotifications, resurfaceNotifications } from './owe';

type Intake = {
  readonly lobbyId: string;
  /** Who sent the command: never told of their own act. */
  readonly senderUserId: string;
  readonly at: string;
  readonly newId: () => string;
};

const person = z.object({ userId: z.string() });

/**
 * A host answered an entry (INTAKE-9): its people, entered in it or who
 * entered it, are owed one notification each, in the command's transaction,
 * through the one writer (ADR 0144). The words never say which answer.
 */
export async function notifyEntryAnswered(
  tx: Tx,
  input: Intake & { readonly entryId: string },
) {
  const people = await query(
    tx,
    person,
    sql`select a.user_id as "userId" from entries e
      join entry_members em on em.entry_id=e.id
      join actors a on a.id=em.actor_id join users u on u.id=a.user_id and u.deleted_at is null
    where e.id=${input.entryId} and e.lobby_id=${input.lobbyId} and e.status in (${listedWord(entryStatuses, 'accepted')},${listedWord(entryStatuses, 'declined')})
    union
    select e.submitted_by_user_id from entries e join users u on u.id=e.submitted_by_user_id and u.deleted_at is null
    where e.id=${input.entryId} and e.lobby_id=${input.lobbyId} and e.status in (${listedWord(entryStatuses, 'accepted')},${listedWord(entryStatuses, 'declined')})`,
  );
  await oweNotifications(tx, {
    kind: 'tournament_entry_answered',
    subject: {
      entry_id: input.entryId,
      notification_lobby_id: input.lobbyId,
    },
    recipients: people
      .filter(({ userId }) => userId !== input.senderUserId)
      .map(({ userId }) => ({ userId, about: null })),
    at: input.at,
    nextId: input.newId,
  });
}

/**
 * A member was invited to judge (INTAKE-8): the account invited is owed one
 * notification. A re-invite after a decline brings that same notification
 * back, unread, rather than writing a second.
 */
export async function notifyJudgeInvited(
  tx: Tx,
  input: Intake & { readonly tournamentJudgeId: string },
) {
  const invited = (
    await query(
      tx,
      person,
      sql`select a.user_id as "userId" from tournament_judges j
        join actors a on a.id=j.actor_id join users u on u.id=a.user_id and u.deleted_at is null
      where j.id=${input.tournamentJudgeId} and j.lobby_id=${input.lobbyId}
        and j.status=${listedWord(tournamentJudgeStatuses, 'invited')}`,
    )
  ).filter(({ userId }) => userId !== input.senderUserId);
  const subject = {
    tournament_judge_id: input.tournamentJudgeId,
    notification_lobby_id: input.lobbyId,
  };
  // Back first, so a row written just below is never told twice.
  await resurfaceNotifications(tx, {
    kind: 'tournament_judge_invited',
    subject,
    userIds: invited.map(({ userId }) => userId),
    at: input.at,
    nextId: input.newId,
  });
  await oweNotifications(tx, {
    kind: 'tournament_judge_invited',
    subject,
    recipients: invited.map(({ userId }) => ({ userId, about: null })),
    at: input.at,
    nextId: input.newId,
  });
}
