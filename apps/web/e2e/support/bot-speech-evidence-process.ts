import { RedisClient } from 'bun';
import { resolve } from 'node:path';
import { idSchema } from '@daisy/protocol/primitives';
import { readLaunchDatabase } from './launch-evidence-database';
import { requireLaunchSlot } from './room-launch-slot';

/**
 * The seats the capture worker reports it hears now (DEC-226): its own report
 * that it subscribed to a seat's track and reads it, renewed every 10 s while
 * it does and gone 30 s after (`createCaptureHeardOperations`). It exists
 * during a speech, while transcript observations are written only as clips
 * are cut: at a pause, the clip bound or the stream's end (ISSUE-1566).
 * Read-only, in this slot's own Redis namespace.
 */
async function heardParticipants(roundId: string) {
  const slot = requireLaunchSlot(
    resolve(import.meta.dir, '../../../..'),
    process.env,
  );
  const redis = new RedisClient(process.env.E2E_REDIS_URL!);
  try {
    const keys = (await redis.send('KEYS', [
      `${slot.namespace}:v1:captureheard:${roundId}:*`,
    ])) as string[];
    const seats = await Promise.all(keys.map((key) => redis.get(key)));
    return new Set(seats.filter((seat): seat is string => seat !== null));
  } finally {
    redis.close();
  }
}

/**
 * Provider accounting of every bot seat's runs, each seat's authored lines
 * (ADR 0122), where each seat's capture began in each speech, the seats
 * capture hears now and each bot seat's interjection commands (ADR 0950);
 * counts, lengths, offsets, types and states only, never text.
 */
if (import.meta.main) {
  try {
    const roundId = idSchema.parse(Bun.argv[2]);
    const runs = await readLaunchDatabase(
      (
        tx,
      ) => tx`select p.seat_kind as "seatKind",p.side,p.slot,a.kind,a.model,s.rules_segment_key as segment,
        case when a.kind='judging'
          then (case when t.answered_at is not null then 'received' end)
          else a.configuration_snapshot->>'providerOutcome' end as outcome,
        a.requests,a.input_tokens as "inputTokens",a.output_tokens as "outputTokens",a.characters
        from agent_runs a join round_participants p on p.id=a.round_participant_id
        left join round_judging_attempts t on t.agent_run_id=a.id
        left join round_segments s on s.round_id=p.round_id and s.id=a.configuration_snapshot->>'segmentId'
        where p.round_id=${roundId} order by p.seat_kind,p.side,p.slot,a.kind,a.started_at`,
    );
    const lines = await readLaunchDatabase(
      (
        tx,
      ) => tx`select p.seat_kind as "seatKind",p.side,p.slot,char_length(u.text) as characters,u.complete,u.interrupted
        from utterances u join round_participants p on p.id=u.round_participant_id
        join round_segments s on s.id=u.segment_id
        where u.round_id=${roundId} and u.bot_phrase_id is not null
        order by s.sequence,u.sequence`,
    );
    // The seal's own derivation: the first observation from the segment start.
    const captures = await readLaunchDatabase(
      (
        tx,
      ) => tx`select p.seat_kind as "seatKind",p.side,p.slot,s.rules_segment_key as segment,
        greatest(0,floor(extract(epoch from min(o.observed_from)-s.started_at)*1000))::integer as "captureStartMs"
        from transcript_observations o join round_participants p on p.id=o.round_participant_id
        join round_segments s on s.id=o.segment_id
        where o.round_id=${roundId}
        group by p.seat_kind,p.side,p.slot,s.sequence,s.rules_segment_key,s.started_at
        order by s.sequence,p.seat_kind,p.side,p.slot`,
    );
    // A bot seat's points (ADR 0950): its interjection commands, matched
    // through its own agent runs, in the speech they were applied in.
    const presses = await readLaunchDatabase(
      (
        tx,
      ) => tx`select p.seat_kind as "seatKind",p.side,p.slot,s.rules_segment_key as segment,c.type
        from round_commands c join agent_runs a on c.service_id='agent-run:'||a.id
        join round_participants p on p.id=a.round_participant_id
        join round_segments s on s.round_id=c.round_id and c.applied_at>=s.started_at
          and (s.ended_at is null or c.applied_at<s.ended_at)
        where c.round_id=${roundId}
          and c.type in ('request_floor','grant_floor','decline_requests','end_interjection')
        order by c.applied_at`,
    );
    const hearing = await heardParticipants(roundId);
    const seats = await readLaunchDatabase(
      (
        tx,
      ) => tx`select id,seat_kind as "seatKind",side,slot from round_participants
        where round_id=${roundId} order by seat_kind,side,slot`,
    );
    const heard = (
      seats as {
        id: string;
        seatKind: string;
        side: string | null;
        slot: number;
      }[]
    )
      .filter((seat) => hearing.has(seat.id))
      .map(({ seatKind, side, slot }) => ({ seatKind, side, slot }));
    process.stdout.write(
      JSON.stringify({ runs, lines, captures, heard, presses }),
    );
  } catch {
    process.stderr.write(
      `${JSON.stringify({ event: 'bot.speech.evidence', outcome: 'refused' })}\n`,
    );
    process.exitCode = 1;
  }
}
