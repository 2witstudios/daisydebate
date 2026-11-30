import { requireTestServices } from '@daisy/config';
import { assertRejects } from '@daisy/errors/testing';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createBotSeat } from './bot-publication.test-support';
import { withGeneration } from './bot-generation.test-support';
setupRitewayBun();
requireTestServices(process.env);

test('a bot seat reads its speech’s points as stored, its own commands matched through every agent run of its seat (BOTI-1)', async () => {
  let peer: Awaited<ReturnType<typeof createBotSeat>>;
  await withGeneration(
    async ({ fixture, target, operations }) => {
      const first = await operations.claimWorker(target);
      const [segment] =
        await fixture.sql`select started_at, duration_ms, due_at from round_segments where id=${target.segmentId}`;
      const startedMs = segment.started_at.getTime();
      const at = (ms: number) => new Date(startedMs + ms).toISOString();
      // The seat offered under its first claim, then was claimed again: its
      // command is still its own, through the first claim's agent run.
      await fixture.sql`insert into round_commands(command_id,round_id,service_id,type,payload_digest,result,resulting_version,applied_at)
        values(${'c'.repeat(24)},${target.roundId},${`agent-run:${first.scope.agentRunId}`},'request_floor',${'d'.repeat(64)},'{}'::jsonb,2,${at(1000)}::timestamptz)`;
      // Another seat's command is not this seat's.
      await fixture.sql`insert into round_commands(command_id,round_id,actor_id,type,payload_digest,result,resulting_version,applied_at)
        select ${'e'.repeat(24)},${target.roundId},actor_id,'grant_floor',${'f'.repeat(64)},'{}'::jsonb,3,${at(1500)}::timestamptz
        from round_participants where id=${peer.id}`;
      // The worker is lost and the seat claimed again, before the checkpoint
      // below (which this test's rules would not hydrate) is written.
      await fixture.sql`update round_bot_publications set lease_expires_at=clock_timestamp()-interval '1 second' where round_id=${target.roundId}`;
      const claim = await operations.claimWorker(target);
      await fixture.sql`update rounds set runtime_state = jsonb_set(jsonb_set(runtime_state,
          '{interjection}', (${JSON.stringify({
            phase: 'requested',
            requests: [
              {
                participant_id: target.roundParticipantId,
                kind: 'poi',
                requested_at: at(1000),
              },
            ],
          })}::text)::jsonb),
          '{request_cooldowns}', (${JSON.stringify([
            { participant_id: peer.id, kind: 'poi', until: at(9000) },
          ])}::text)::jsonb)
        where id=${target.roundId}`;
      // A point the peer held from 2000 to 4000 ms.
      await fixture.sql`insert into round_speaking_intervals(id,round_id,segment_id,round_participant_id,started_at,ended_at,started_version,ended_version)
        values(${'i'.repeat(24)},${target.roundId},${target.segmentId},${peer.id},${at(2000)}::timestamptz,${at(4000)}::timestamptz,4,5)`;
      const [round] =
        await fixture.sql`select version from rounds where id=${target.roundId}`;
      // The fixture's bot seat holds the speech: its own interval is the
      // owner's, never a point.
      const read = await operations.readFloor(
        claim.scope,
        claim.token,
        target.roundParticipantId,
      );
      assert({
        given:
          'an offer stored under the seat’s earlier claim, a peer’s cooldown, another seat’s grant and a point the peer held',
        should:
          'read the version, the speech’s timing, the standing offer, the cooldown, only this seat’s command and the point',
        actual: { ...read, nowMs: typeof read.nowMs },
        expected: {
          version: round.version,
          nowMs: 'number',
          segment: {
            durationMs: segment.duration_ms,
            dueAtMs: segment.due_at.getTime(),
          },
          interjection: {
            phase: 'requested',
            requests: [
              {
                participantId: target.roundParticipantId,
                requestedAtMs: startedMs + 1000,
              },
            ],
          },
          cooldowns: [{ participantId: peer.id, untilMs: startedMs + 9000 }],
          commands: [{ type: 'request_floor', atMs: startedMs + 1000 }],
          points: [
            {
              participantId: peer.id,
              startedAtMs: startedMs + 2000,
              endedAtMs: startedMs + 4000,
            },
          ],
        },
      });
      await assertRejects({
        given: 'a wrong claim token',
        should: 'refuse the read',
        actual: () =>
          operations.readFloor(claim.scope, 'x'.repeat(43), peer.id),
        code: 'AUTHORIZATION',
      });
    },
    {
      beforeStart: async (fixture, roundId) => {
        peer = await createBotSeat(fixture, roundId, 'negative');
      },
    },
  );
});
