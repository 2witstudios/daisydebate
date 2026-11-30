import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { instantMs } from '@daisy/clock';
import { createAppError } from '@daisy/errors';
import {
  interjectionStateSchema,
  requestCooldownsSchema,
} from '@daisy/protocol/interjection';
import type { BotPublicationScope } from './bot-publication-context';
import { postgresInstantMs, query } from './raw-rows';
import type { Tx } from './tx';

/** The interjection commands a bot seat presses, as `round_commands` types. */
const pressTypes = [
  'request_floor',
  'grant_floor',
  'decline_requests',
  'end_interjection',
] as const;

/**
 * A bot seat's read of its speech's points (BOTI-1), from the stored Round
 * alone, so the seat decides every press from what the database says: the
 * Round's version, the database clock, the speech's length and due instant,
 * the checkpoint's interjection and cooldowns (points only), this seat's own
 * interjection commands in the segment, and each point held in it.
 */
export type BotFloorRead = {
  readonly version: number;
  readonly nowMs: number;
  readonly segment: { readonly durationMs: number; readonly dueAtMs: number };
  readonly interjection:
    | { readonly phase: 'none' }
    | {
        readonly phase: 'requested';
        readonly requests: readonly {
          readonly participantId: string;
          readonly requestedAtMs: number;
        }[];
      }
    | {
        readonly phase: 'speaking';
        readonly holderParticipantId: string;
        readonly grantedAtMs: number;
      };
  readonly cooldowns: readonly {
    readonly participantId: string;
    readonly untilMs: number;
  }[];
  readonly commands: readonly {
    readonly type: string;
    readonly atMs: number;
  }[];
  readonly points: readonly {
    readonly participantId: string;
    readonly startedAtMs: number;
    readonly endedAtMs: number | null;
  }[];
};

/** A jsonb value, as the driver answers it: parsed already, or as text. */
const storedJson = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? JSON.parse(value) : value),
    schema,
  );

/**
 * Reads the seat's floor without a lock. A command counts in the segment
 * whose interval its database instant falls in; a bot seat's commands are
 * matched through its own agent runs (`service_id` is `agent-run:<id>`),
 * every claim's run included, so a restart still sees what it pressed. A
 * point is the speaking interval of any seat but the speech's owner.
 */
export async function readBotFloor(
  tx: Tx,
  scope: Pick<
    BotPublicationScope,
    'roundId' | 'segmentId' | 'roundParticipantId'
  >,
  owner: string,
): Promise<BotFloorRead> {
  const [row] = await query(
    tx,
    z.object({
      version: z.int(),
      interjection: storedJson(interjectionStateSchema),
      cooldowns: storedJson(requestCooldownsSchema),
      now: postgresInstantMs,
      duration_ms: z.int(),
      due_at: postgresInstantMs,
    }),
    sql`select r.version, r.runtime_state->'interjection' as interjection,
        r.runtime_state->'request_cooldowns' as cooldowns, clock_timestamp() as now,
        s.duration_ms, s.due_at
      from rounds r join round_segments s on s.round_id=r.id and s.id=${scope.segmentId}
      where r.id=${scope.roundId}`,
  );
  if (!row) throw createAppError('CONFLICT', 'The segment is not live');
  const commands = await query(
    tx,
    z.object({ type: z.string(), applied_at: postgresInstantMs }),
    sql`select c.type, c.applied_at from round_commands c
      join round_segments s on s.round_id=c.round_id and s.id=${scope.segmentId}
      where c.round_id=${scope.roundId}
        and c.type in (${sql.join(
          pressTypes.map((type) => sql`${type}`),
          sql`,`,
        )})
        and c.applied_at >= s.started_at
        and (s.ended_at is null or c.applied_at < s.ended_at)
        and exists (select 1 from agent_runs a
          where a.round_participant_id=${scope.roundParticipantId}
            and c.service_id = 'agent-run:' || a.id)
      order by c.applied_at`,
  );
  const points = await query(
    tx,
    z.object({
      round_participant_id: z.string(),
      started_at: postgresInstantMs,
      ended_at: postgresInstantMs.nullable(),
    }),
    sql`select round_participant_id, started_at, ended_at
      from round_speaking_intervals
      where round_id=${scope.roundId} and segment_id=${scope.segmentId}
        and round_participant_id <> ${owner}
      order by started_at`,
  );
  const { interjection } = row;
  return {
    version: row.version,
    nowMs: row.now,
    segment: { durationMs: row.duration_ms, dueAtMs: row.due_at },
    interjection:
      interjection.phase === 'none'
        ? { phase: 'none' }
        : interjection.phase === 'requested'
          ? {
              phase: 'requested',
              requests: interjection.requests
                .filter((one) => one.kind === 'poi')
                .map((one) => ({
                  participantId: one.participant_id,
                  requestedAtMs: instantMs(one.requested_at),
                })),
            }
          : {
              phase: 'speaking',
              holderParticipantId: interjection.holder_participant_id,
              grantedAtMs: instantMs(interjection.granted_at),
            },
    cooldowns: row.cooldowns
      .filter((one) => one.kind === 'poi')
      .map((one) => ({
        participantId: one.participant_id,
        untilMs: instantMs(one.until),
      })),
    commands: commands.map((command) => ({
      type: command.type,
      atMs: command.applied_at,
    })),
    points: points.map((point) => ({
      participantId: point.round_participant_id,
      startedAtMs: point.started_at,
      endedAtMs: point.ended_at,
    })),
  };
}
