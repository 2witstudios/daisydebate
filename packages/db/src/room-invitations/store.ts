import { actorKinds } from '../schema/actors';
import { listedWord } from '../lifecycle-sql';
import { createAppError, createRefusal } from '@daisy/errors';
import {
  settledRoomInvitations,
  type InvitationDecision,
  type InvitationEndDecision,
  type InviteeFacts,
  type PendingRoomInvitation,
  type RoomInvitationView,
  roomInvitationStates,
} from '@daisy/protocol/room-invitations';
import { type RoomAssemblyState } from '@daisy/protocol/room-contract';
import { type SeatKind, seatKindSchema } from '@daisy/protocol/seats';
import { eq, sql } from 'drizzle-orm';
import { lockAuthorizationActors } from '../authorization';
import type { authorizationAccountFact } from '../authorization';
import { instrumented, type DatabaseEventSink } from '../instrumented';
import { oweNotifications } from '../notifications/owe';
import { run, query } from '../raw-rows';
import {
  appendRoomChanged,
  roomFacts,
  transactionNow,
  type Caller,
} from '../room-command-facts';
import type { roomCommandTransaction } from '../room-command-transaction';
import {
  deleteExpiredBatch,
  requireRetentionBounds,
  type RetentionBatch,
} from '../retention';
import { roomInvitations } from '../schema/room-invitations';
import { invitationOpen, invitationPending } from './open';
import { rooms } from '../schema/rooms';
import type { Tx } from '../tx';
import { z } from 'zod';

type Account = ReturnType<typeof authorizationAccountFact>;

/** A Room invitation open to its invitee, as their Home names it. */
export type OpenRoomInvitation = {
  readonly roomId: string;
  readonly title: string;
  /** The inviting host's username. */
  readonly inviter: string;
  readonly seat: SeatKind;
};

const pendingRows = (tx: Tx, roomId: string, now: string) =>
  query(
    tx,
    z.object({
      id: z.string(),
      inviteeActorId: z.string(),
      inviterActorId: z.string(),
      seat: seatKindSchema,
      expiresAt: z.string(),
    }),
    sql`select id,invitee_actor_id as "inviteeActorId",inviter_actor_id as "inviterActorId",seat,
        to_char(expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "expiresAt"
      from room_invitations i where i.room_id=${roomId} and ${invitationPending(sql`${now}::timestamptz`, sql`i`)}
      order by created_at,id`,
  );

/** A Room's invitations whose time ran out end as expired, and free their holds. */
const lapse = async (tx: Tx, roomId: string, now: string) => {
  const lapsed = await query(
    tx,
    z.object({ invitee_actor_id: z.string() }),
    sql`update room_invitations set state=${listedWord(roomInvitationStates, 'expired')},ended_at=${now}::timestamptz
      where room_id=${roomId} and state=${listedWord(roomInvitationStates, 'pending')} and expires_at<=${now}::timestamptz
      returning invitee_actor_id`,
  );
  for (const { invitee_actor_id } of lapsed)
    await run(
      tx,
      sql`delete from room_seat_holds where room_id=${roomId} and actor_id=${invitee_actor_id}`,
    );
};

/** Whether a block stands between two actors, either way. */
const blocked = async (tx: Tx, a: string, b: string) =>
  (
    await query(
      tx,
      z.object({ present: z.literal(1) }),
      sql`select 1 as present from contact_pairs where low_actor_id=${a < b ? a : b} and high_actor_id=${a < b ? b : a}
        and (low_blocks_high or high_blocks_low)`,
    )
  ).length > 0;

/** The Room row locked, then its state; touching it bumps only the sync version. */
const lockRoom = async (tx: Tx, roomId: string) => {
  const [row] = await tx
    .select()
    .from(rooms)
    .where(eq(rooms.id, roomId))
    .for('update');
  if (!row) throw createAppError('NOT_FOUND');
  return (await roomFacts(tx, row)).state;
};
const touchRoom = async (tx: Tx, room: RoomAssemblyState) => {
  const changeVersion = room.changeVersion + 1;
  await tx.update(rooms).set({ changeVersion }).where(eq(rooms.id, room.id));
  await appendRoomChanged(tx, room.id, changeVersion);
};

/**
 * Room invitations (ADR 0124): a host names a member for a seat kind, the
 * invitation holds that seat, and the invitee is told in the same
 * transaction. Commands take the Room row lock, so they serialize with Room
 * commands; the decision itself is the caller's pure rule.
 */
export const roomInvitationOperations = ({
  database,
  transaction,
  eventSink,
}: {
  readonly database: Tx;
  readonly transaction: ReturnType<typeof roomCommandTransaction>;
  readonly eventSink?: DatabaseEventSink | undefined;
}) => ({
  /**
   * A Room's live invitations as one viewer may see them: the host sees
   * every one, an invitee only their own, anyone else none.
   */
  readRoomInvitations(input: {
    readonly roomId: string;
    readonly viewerActorId: string;
    readonly now: string;
  }): Promise<readonly RoomInvitationView[]> {
    return instrumented(eventSink, 'readRoomInvitations', () =>
      query(
        database,
        z.object({
          id: z.string(),
          seat: seatKindSchema,
          invitee: z.string(),
          inviter: z.string(),
          expiresAt: z.string(),
        }),
        sql`select i.id,i.seat,coalesce(iu.username,'') as invitee,coalesce(hu.username,'') as inviter,
            to_char(i.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "expiresAt"
          from room_invitations i join rooms r on r.id=i.room_id
          join actors ia on ia.id=i.invitee_actor_id left join users iu on iu.id=ia.user_id
          join actors ha on ha.id=i.inviter_actor_id left join users hu on hu.id=ha.user_id
          where i.room_id=${input.roomId}
            and ${invitationOpen(sql`${input.now}::timestamptz`, { invitation: sql`i`, room: sql`r` })}
            and (r.host_actor_id=${input.viewerActorId} or i.invitee_actor_id=${input.viewerActorId})
          order by i.created_at,i.id`,
      ),
    );
  },
  /**
   * The newest invitation open to one invitee, with its Room and host, for
   * their Home's next step; null when none is open. A blocked pair, either
   * way, shows none, as the invitation could not be sent today.
   */
  async readOwnOpenRoomInvitation(input: {
    readonly inviteeActorId: string;
    readonly now: string;
  }): Promise<OpenRoomInvitation | null> {
    const [row] = await instrumented(
      eventSink,
      'readOwnOpenRoomInvitation',
      () =>
        query(
          database,
          z.object({
            roomId: z.string(),
            title: z.string(),
            inviter: z.string().min(1),
            seat: seatKindSchema,
          }),
          sql`select r.id as "roomId",r.title,hu.username as inviter,i.seat
          from room_invitations i join rooms r on r.id=i.room_id
          join actors ha on ha.id=i.inviter_actor_id join users hu on hu.id=ha.user_id and hu.deleted_at is null
          where i.invitee_actor_id=${input.inviteeActorId}
            and ${invitationOpen(sql`${input.now}::timestamptz`, { invitation: sql`i`, room: sql`r` })}
            and not exists (select 1 from contact_pairs p
              where ((p.low_actor_id=i.invitee_actor_id and p.high_actor_id=i.inviter_actor_id)
                  or (p.low_actor_id=i.inviter_actor_id and p.high_actor_id=i.invitee_actor_id))
                and (p.low_blocks_high or p.high_blocks_low))
          order by i.created_at desc,i.id desc limit 1`,
        ),
    );
    return row ?? null;
  },
  inviteToRoom(input: {
    readonly caller: Caller;
    readonly roomId: string;
    readonly username: string;
    readonly seat: SeatKind;
    readonly ids: { readonly invitation: string };
    /** Mints the invitee's notification ids (ADR 0144). */
    readonly nextId: () => string;
    /** The participant admission rule over the invitee's locked account. */
    readonly admitted: (account: Account) => boolean;
    readonly decide: (facts: {
      readonly room: RoomAssemblyState;
      readonly invitee: InviteeFacts;
      readonly pending: readonly PendingRoomInvitation[];
      readonly now: string;
    }) => InvitationDecision;
  }): Promise<{ readonly invitationId: string }> {
    return instrumented(eventSink, 'inviteToRoom', () =>
      transaction(async (tx) => {
        const [found] = await query(
          tx,
          z.object({ actor_id: z.string(), user_id: z.string() }),
          sql`select a.id as actor_id,u.id as user_id from users u
            join actors a on a.user_id=u.id and a.kind=${listedWord(actorKinds, 'human')}
            where lower(u.username)=lower(${input.username}) and u.deleted_at is null`,
        );
        const actorIds = [
          ...new Set([
            input.caller.actorId,
            ...(found ? [found.actor_id] : []),
          ]),
        ].sort();
        const accounts = await lockAuthorizationActors(tx, actorIds, {
          maxActors: 2,
        });
        const room = await lockRoom(tx, input.roomId);
        // Only a host invites: a Room no person hosts has no one to (TAB-6).
        const hostActorId = room.hostActorId;
        if (hostActorId === null) throw createRefusal('CONFLICT', 'not-host');
        const now = await transactionNow(tx);
        await lapse(tx, room.id, now);
        const inviteeAccount = found
          ? (accounts.find((account) => account?.actorId === found.actor_id) ??
            null)
          : null;
        const invitee: InviteeFacts = found
          ? {
              actorId: found.actor_id,
              eligible:
                inviteeAccount !== null &&
                !inviteeAccount.erased &&
                input.admitted(inviteeAccount),
              blocked: await blocked(tx, hostActorId, found.actor_id),
            }
          : null;
        const decision = input.decide({
          room,
          invitee,
          pending: await pendingRows(tx, room.id, now),
          now,
        });
        if (!decision.ok) throw createRefusal('CONFLICT', decision.refusal);
        if (decision.kind === 'repeat')
          return { invitationId: decision.invitationId };
        if (!found) throw createAppError('INVARIANT');
        await run(
          tx,
          sql`insert into room_invitations(id,room_id,invitee_actor_id,inviter_actor_id,seat,state,expires_at,created_at)
          values(${input.ids.invitation},${room.id},${decision.inviteeActorId},${input.caller.actorId},
            ${decision.seat},${listedWord(roomInvitationStates, 'pending')},${decision.expiresAt}::timestamptz,${now}::timestamptz)`,
        );
        await run(
          tx,
          sql`insert into room_seat_holds(room_id,actor_id,seat,until)
          values(${room.id},${decision.inviteeActorId},${decision.seat},${decision.expiresAt}::timestamptz)
          on conflict (room_id,actor_id) do update set seat=excluded.seat,until=excluded.until`,
        );
        await touchRoom(tx, room);
        await oweNotifications(tx, {
          kind: 'room_invitation',
          subject: { room_invitation_id: input.ids.invitation },
          recipients: [{ userId: found.user_id, about: input.caller.actorId }],
          at: now,
          nextId: input.nextId,
        });
        return { invitationId: input.ids.invitation };
      }),
    );
  },
  /**
   * Retention: an ended invitation goes 30 days after it ended (ADR 0124).
   * One whose time ran out in a Room nothing touched since ends first, as
   * expired at its own expiry, so it is purged on the same clock. The sweep
   * holds no Room lock, so the outer statement tests the row again: one a Room
   * command ended while the sweep waited on it is left as that command wrote
   * it. The seat each one held is freed by a second statement, after the first
   * has committed and let go of the invitation rows: a restriction or an
   * erasure deletes holds before invitations, and one statement taking them
   * the other way round could deadlock with it. That statement looks for any
   * hold an ended invitation left, not only this run's, so a run that died
   * between the two is made good by the next. Only a hold whose own time has
   * passed goes, so a newer invitation's hold for that member stays.
   */
  purgeEndedRoomInvitations(batch: RetentionBatch) {
    return instrumented(eventSink, 'purgeEndedRoomInvitations', async () => {
      // Refused bounds change nothing: checked before the first write.
      requireRetentionBounds(batch);
      await run(
        database,
        sql`update room_invitations set state=${listedWord(roomInvitationStates, 'expired')},ended_at=expires_at
        where id in (select id from room_invitations where state=${listedWord(roomInvitationStates, 'pending')}
            and expires_at <= clock_timestamp() order by id limit ${batch.limit})
          and state=${listedWord(roomInvitationStates, 'pending')} and expires_at <= clock_timestamp()`,
      );
      await run(
        database,
        sql`delete from room_seat_holds
        where (room_id, actor_id) in (
            select h.room_id, h.actor_id from room_seat_holds h
            join room_invitations i on i.room_id=h.room_id
              and i.invitee_actor_id=h.actor_id and i.state<>${listedWord(roomInvitationStates, 'pending')}
            where h.until <= clock_timestamp() limit ${batch.limit})
          and until <= clock_timestamp()`,
      );
      return deleteExpiredBatch(
        database,
        {
          table: roomInvitations,
          key: roomInvitations.id,
          at: roomInvitations.endedAt,
        },
        batch,
      );
    });
  },
  /** The invitee declines, or the host withdraws; the seat it held is free again. */
  endRoomInvitation(input: {
    readonly caller: Caller;
    readonly invitationId: string;
    readonly end: 'decline' | 'withdraw';
    readonly decide: (facts: {
      readonly invitation: PendingRoomInvitation | null;
      readonly hostActorId: string;
      readonly now: string;
    }) => InvitationEndDecision;
  }): Promise<{ readonly roomId: string }> {
    return instrumented(eventSink, 'endRoomInvitation', () =>
      transaction(async (tx) => {
        const [owner] = await query(
          tx,
          z.object({ room_id: z.string() }),
          sql`select room_id from room_invitations where id=${input.invitationId}`,
        );
        if (!owner) throw createRefusal('CONFLICT', 'invitation-ended');
        await lockAuthorizationActors(tx, [input.caller.actorId], {
          maxActors: 1,
        });
        const room = await lockRoom(tx, owner.room_id);
        // An invitation is a host's: a Room no person hosts never holds one.
        const hostActorId = room.hostActorId;
        if (hostActorId === null) throw createRefusal('CONFLICT', 'not-host');
        const now = await transactionNow(tx);
        const invitation =
          (await pendingRows(tx, room.id, now)).find(
            (row) => row.id === input.invitationId,
          ) ?? null;
        const decision = input.decide({
          invitation,
          hostActorId,
          now,
        });
        if (!decision.ok || !invitation)
          throw createRefusal(
            'CONFLICT',
            decision.ok ? 'invitation-ended' : decision.refusal,
          );
        await run(
          tx,
          sql`update room_invitations set state=${decision.state},ended_at=${now}::timestamptz
          where id=${invitation.id}`,
        );
        await run(
          tx,
          sql`delete from room_seat_holds where room_id=${room.id} and actor_id=${invitation.inviteeActorId}`,
        );
        await touchRoom(tx, room);
        return { roomId: room.id };
      }),
    );
  },
});

/**
 * Applies a Room change to its pending invitations under the Room row lock
 * the change holds (ADR 0124): the protocol's rule names which end,
 * accepted or expired, and each ended one frees the seat it held.
 */
export async function settleRoomInvitationsAfter(
  tx: Tx,
  room: RoomAssemblyState,
  now: string,
) {
  // An invitation whose time ran out ends now, whatever else changed.
  await lapse(tx, room.id, now);
  const ended = settledRoomInvitations(
    room,
    await pendingRows(tx, room.id, now),
  );
  for (const invitation of ended) {
    await run(
      tx,
      sql`update room_invitations set state=${invitation.state},ended_at=${now}::timestamptz
      where id=${invitation.id} and state=${listedWord(roomInvitationStates, 'pending')}`,
    );
    await run(
      tx,
      sql`delete from room_seat_holds where room_id=${room.id} and actor_id=${invitation.inviteeActorId}`,
    );
  }
}

/**
 * A restricted member's pending invitations, sent or received, end as
 * expired and free their holds (ADR 0124), under each Room's row lock taken
 * in id order. Returns the Rooms whose invitations ended, for the caller to
 * ring.
 */
export async function endMemberRoomInvitations(
  tx: Tx,
  actorId: string,
  now: string,
): Promise<readonly string[]> {
  const involved = await query(
    tx,
    z.object({ room_id: z.string() }),
    sql`select distinct room_id from room_invitations where state=${listedWord(roomInvitationStates, 'pending')}
      and (invitee_actor_id=${actorId} or inviter_actor_id=${actorId}) order by room_id`,
  );
  if (involved.length === 0) return [];
  const roomIds = involved.map((row) => row.room_id);
  await run(
    tx,
    sql`select id from rooms where id in (${sql.join(
      roomIds.map((id) => sql`${id}`),
      sql`,`,
    )}) order by id for update`,
  );
  const ended = await query(
    tx,
    z.object({ room_id: z.string(), invitee_actor_id: z.string() }),
    sql`update room_invitations set state=${listedWord(roomInvitationStates, 'expired')},ended_at=${now}::timestamptz
      where state=${listedWord(roomInvitationStates, 'pending')} and (invitee_actor_id=${actorId} or inviter_actor_id=${actorId})
      returning room_id,invitee_actor_id`,
  );
  for (const { room_id, invitee_actor_id } of ended)
    await run(
      tx,
      sql`delete from room_seat_holds where room_id=${room_id} and actor_id=${invitee_actor_id}`,
    );
  return [...new Set(ended.map((row) => row.room_id))].sort();
}
