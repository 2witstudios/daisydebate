import { requireTestServices } from '@daisy/config';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createBotSeat } from './bot-publication.test-support';
import { withGeneration } from './bot-generation.test-support';
setupRitewayBun();
requireTestServices(process.env);

test('a restarted bot claim carries its segment as stored: its sequence, the frozen fact and every line’s end (INTX-20)', async () => {
  let peer: Awaited<ReturnType<typeof createBotSeat>>;
  await withGeneration(
    async ({ fixture, target, operations }) => {
      const first = await operations.claimWorker(target);
      const [segment] =
        await fixture.sql`select started_at, sequence from round_segments where id=${target.segmentId}`;
      const startedMs = segment.started_at.getTime();
      const at = (ms: number) => new Date(startedMs + ms).toISOString();
      // The bot's question, authored from 1000 ms for 2000 ms.
      await fixture.sql`insert into utterances(id,round_id,segment_id,round_participant_id,sequence,text,complete,bot_phrase_id,bot_duration_ms,created_at)
      values(${'v'.repeat(24)},${target.roundId},${target.segmentId},${target.roundParticipantId},0,'Why?',true,${'p'.repeat(24)},2000,${at(1000)}::timestamptz)`;
      // The peer's answer, captured from 4000 ms for 1500 ms.
      await fixture.sql`insert into utterances(id,round_id,segment_id,round_participant_id,sequence,text,clip_key,capture_track_id,capture_start_offset_ms,capture_duration_ms,capture_worker_epoch,capture_body_digest)
      values(${'u'.repeat(24)},${target.roundId},${target.segmentId},${peer.id},1,'Because.',${'a'.repeat(64)},'TR_peer',4000,1500,1,${'b'.repeat(64)})`;
      // The worker is lost; another claims the seat.
      await fixture.sql`update round_bot_publications set lease_expires_at=clock_timestamp()-interval '1 second' where round_id=${target.roundId}`;
      const restarted = await operations.claimWorker(target);
      assert({
        given:
          'a claim before any line, and a claim restarted after the bot’s authored question and the peer’s captured answer',
        should:
          'carry the segment’s sequence, the Round’s frozen bot-interjections fact (off by default, so no part in points) and each line’s end in transcript order',
        actual: { first: first.record, restarted: restarted.record },
        expected: {
          first: {
            sequence: segment.sequence,
            interjections: false,
            lines: [],
            point: null,
          },
          restarted: {
            sequence: segment.sequence,
            interjections: false,
            lines: [
              {
                participantId: target.roundParticipantId,
                endedAtMs: startedMs + 3000,
              },
              { participantId: peer.id, endedAtMs: startedMs + 5500 },
            ],
            point: null,
          },
        },
      });
    },
    {
      beforeStart: async (fixture, roundId) => {
        peer = await createBotSeat(fixture, roundId, 'negative');
      },
    },
  );
});
