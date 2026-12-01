import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { seatKindSchema, type SeatKind } from '@daisy/protocol/seats';
import { instrumented, type DatabaseEventSink } from '../instrumented';
import { query } from '../raw-rows';
import type { Tx } from '../tx';
import { invitationOpen } from './open';

/** A Room invitation open to its invitee, as their Home names it. */
type OpenRoomInvitation = {
  readonly roomId: string;
  readonly title: string;
  /** The inviting host's username. */
  readonly inviter: string;
  readonly seat: SeatKind;
};

/**
 * Room invitations' read for an invitee's Home (LAUNCH-14): the newest
 * invitation open to them, with its Room and host, or null. A blocked pair,
 * either way, shows none, as the invitation could not be sent today. It is
 * a browse read, never on the Room command lane.
 */
export const readOwnOpenRoomInvitation = (
  database: Tx,
  input: { readonly inviteeActorId: string; readonly now: string },
  eventSink?: DatabaseEventSink,
): Promise<OpenRoomInvitation | null> =>
  instrumented(eventSink, 'readOwnOpenRoomInvitation', async () => {
    const [row] = await query(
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
    );
    return row ?? null;
  });
