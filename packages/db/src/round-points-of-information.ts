import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { seatKinds } from '@daisy/protocol/seats';
import type { SpeechPoints } from '@daisy/protocol/round-ballot-read';
import { listedWord, listedWords } from './lifecycle-sql';
import { segmentTypes } from '@daisy/protocol/format';
import { roundCommandTypes } from './schema/round-commands';
import { query } from './raw-rows';
import type { Tx } from './tx';

/**
 * Each speech's points of information, offered and taken, as its judge reads
 * them (INTJ-11), derived from the command log alone. The log keeps each
 * accepted command's type, actor and database instant, never its payload, so
 * the seat names the kind: only a debater asks for a point, and only the
 * speaker answers one (a bench's and a hand's askers are judges, a hand's
 * granter the moderator). A bot's seat commands through its AgentRun, so its
 * row names the run's service, not an actor (BOTI-6). A command counts in the
 * speech whose interval its instant falls in. The point commands ADR 0936
 * issued count as history.
 */
export async function pointsOfInformationBySpeech(
  tx: Tx,
  roundId: string,
): Promise<readonly SpeechPoints[]> {
  const asked = listedWords(roundCommandTypes, ['request_floor', 'offer_poi']);
  const taken = listedWords(roundCommandTypes, ['grant_floor', 'accept_poi']);
  return query(
    tx,
    z.object({ sequence: z.int(), offered: z.int(), taken: z.int() }),
    sql`
      select s.sequence,
             count(*) filter (where c.type in ${asked})::int as offered,
             count(*) filter (where c.type in ${taken})::int as taken
        from round_commands c
        join round_segments s
          on s.round_id = c.round_id
         and s.type = ${listedWord(segmentTypes, 'speech')}
         and c.applied_at >= s.started_at
         and c.applied_at < coalesce(s.ended_at, 'infinity'::timestamptz)
       where c.round_id = ${roundId}
         and (c.type in ${asked} or c.type in ${taken})
         and exists (
           select 1 from round_participants p
            where p.round_id = c.round_id
              and p.seat_kind in ${listedWords(seatKinds, ['side', 'speaker'])}
              and (p.actor_id = c.actor_id
                or exists (
                  select 1 from agent_runs r
                   where r.round_participant_id = p.id
                     and c.service_id = 'agent-run:' || r.id)))
       group by s.sequence
       order by s.sequence`,
  );
}
