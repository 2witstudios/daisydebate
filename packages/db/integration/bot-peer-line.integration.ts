import { requireTestServices } from '@daisy/config';
import { assertRejects } from '@daisy/errors/testing';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createBotSeat } from './bot-publication.test-support';
import { withGeneration } from './bot-generation.test-support';
setupRitewayBun();
requireTestServices(process.env);

test('a bot reads what capture has made of a peer’s sound at an instant (its line, no words, or nothing yet), under its own live claim only', async () => {
  let peer: Awaited<ReturnType<typeof createBotSeat>>;
  let bot: Awaited<ReturnType<typeof createBotSeat>>;
  await withGeneration(
    async ({ fixture, target, operations }) => {
      const claim = await operations.claimWorker(target);
      const [segment] =
        await fixture.sql`select started_at from round_segments where id=${target.segmentId}`;
      const startedMs = segment.started_at.getTime();
      const at = (ms: number) => new Date(startedMs + ms).toISOString();
      const reads = (peers: readonly string[], ms: number) =>
        operations.readPeerLine(claim.scope, claim.token, peers, at(ms));
      const none = await reads([peer.id], 2000);
      // The peer's first clip covers 1000 to 3000 ms of the segment, its
      // closing pause included.
      await fixture.sql`insert into utterances(id,round_id,segment_id,round_participant_id,sequence,text,clip_key,capture_track_id,capture_start_offset_ms,capture_duration_ms,capture_worker_epoch,capture_body_digest)
      values(${'u'.repeat(24)},${target.roundId},${target.segmentId},${peer.id},0,'What is your strongest example?',${'a'.repeat(64)},'TR_peer',1000,2000,1,${'b'.repeat(64)})`;
      // The bot's own line, on air across the whole stretch, is not the peer's words.
      await fixture.sql`insert into utterances(id,round_id,segment_id,round_participant_id,sequence,text,complete,bot_phrase_id,bot_duration_ms,created_at)
      values(${'v'.repeat(24)},${target.roundId},${target.segmentId},${target.roundParticipantId},1,'Why?',true,${'p'.repeat(24)},9000,${at(0)}::timestamptz)`;
      assert({
        given:
          'a peer clip from 1000 to 3000 ms of the claim’s segment, read before it exists, inside it, and just outside the clocks’ 100 ms allowance at either end',
        should: 'find the line only for an instant that clip holds',
        actual: {
          none,
          inside: await reads([peer.id], 2000),
          before: await reads([peer.id], 899),
          after: await reads([peer.id], 3101),
          nobody: await reads([], 2000),
        },
        expected: {
          none: 'pending',
          inside: 'line',
          before: 'pending',
          after: 'pending',
          nobody: 'pending',
        },
      });
      // The peer spoke again from 3200 ms: their last words are in a second
      // clip that capture has not written yet. The first clip, which ended
      // after its 500 ms pause, must not stand in for it.
      const secondPending = await reads([peer.id], 3600);
      await fixture.sql`insert into utterances(id,round_id,segment_id,round_participant_id,sequence,text,clip_key,capture_track_id,capture_start_offset_ms,capture_duration_ms,capture_worker_epoch,capture_body_digest)
      values(${'x'.repeat(24)},${target.roundId},${target.segmentId},${peer.id},3,'Or have you none?',${'c'.repeat(64)},'TR_peer',3150,1000,1,${'d'.repeat(64)})`;
      assert({
        given:
          'a peer who spoke again after their first clip closed, read while the second clip is pending and once it is written',
        should: 'wait for the clip that holds their last words',
        actual: { secondPending, written: await reads([peer.id], 3600) },
        expected: { secondPending: 'pending', written: 'line' },
      });
      // Then a cough: capture hears the stretch from 4150 to 4900 ms through
      // and writes no line for it. It records every stretch it heard, the
      // first clip's among them.
      const coughPending = await reads([peer.id], 4400);
      await fixture.sql`insert into transcript_segments(round_id,segment_id,round_participant_id) values(${target.roundId},${target.segmentId},${peer.id}) on conflict do nothing`;
      await fixture.sql`insert into transcript_observations(id,round_id,segment_id,round_participant_id,track_id,worker_epoch,observed_from,observed_until)
      values(${'m'.repeat(24)},${target.roundId},${target.segmentId},${peer.id},'TR_peer',1,${at(1000)}::timestamptz,${at(3000)}::timestamptz),
      (${'n'.repeat(24)},${target.roundId},${target.segmentId},${peer.id},'TR_peer',1,${at(4150)}::timestamptz,${at(4900)}::timestamptz)`;
      assert({
        given:
          'a stretch capture heard through and wrote no line for, read before it was recorded, inside it, within the clocks’ 100 ms allowance of its end, by another seat, and a heard stretch that does have a line',
        should:
          'say no words only for that peer’s instant the stretch holds with the allowance to spare, and the line wherever there is one',
        actual: {
          coughPending,
          inside: await reads([peer.id], 4400),
          nearEnd: await reads([peer.id], 4850),
          another: await reads([bot.id], 4400),
          withLine: await reads([peer.id], 2000),
        },
        expected: {
          coughPending: 'pending',
          inside: 'none',
          nearEnd: 'pending',
          another: 'pending',
          withLine: 'line',
        },
      });
      const since = (fromMs: number, untilMs: number) =>
        operations.readPeerLine(
          claim.scope,
          claim.token,
          [peer.id],
          at(untilMs),
          at(fromMs),
        );
      assert({
        given:
          'that cough read as the close of a run of brief sounds: one that began inside the clip before it, and one that began after that clip',
        should:
          'find the line when any sound of the run falls in a clip that has one, and no words when none does',
        actual: [await since(3600, 4400), await since(4300, 4400)],
        expected: ['line', 'none'],
      });
      await assertRejects({
        given: 'a run said to begin after it ended',
        should: 'refuse the read',
        actual: () => since(4500, 4400),
        code: 'VALIDATION',
      });
      // A bot peer's words are authored, not captured: one more seat, speaking
      // a 2000 ms phrase from 5000 ms into the segment, still open and then closed.
      await fixture.sql`insert into utterances(id,round_id,segment_id,round_participant_id,sequence,text,complete,bot_phrase_id,bot_duration_ms,created_at)
      values(${'w'.repeat(24)},${target.roundId},${target.segmentId},${bot.id},2,'Why is that?',false,${'q'.repeat(24)},2000,${at(5000)}::timestamptz)`;
      const stillPlaying = await reads([bot.id], 6000);
      await fixture.sql`update utterances set complete=true where id=${'w'.repeat(24)}`;
      assert({
        given:
          'a bot peer’s authored line from 5000 to 7000 ms, read while it plays, once closed, and past its end',
        should:
          'count only once closed, for an instant its audio holds or that was heard up to 500 ms after it ended',
        actual: {
          stillPlaying,
          closed: await reads([bot.id], 6000),
          past: await reads([bot.id], 7501),
          heardLate: await reads([bot.id], 7400),
        },
        expected: {
          stillPlaying: 'pending',
          closed: 'line',
          past: 'pending',
          heardLate: 'line',
        },
      });
      // The bot peer's next phrase starts 100 ms after the first ended and is
      // still on air: the first, closed, must not stand in for its words.
      await fixture.sql`insert into utterances(id,round_id,segment_id,round_participant_id,sequence,text,complete,bot_phrase_id,bot_duration_ms,created_at)
      values(${'y'.repeat(24)},${target.roundId},${target.segmentId},${bot.id},4,'Tell me.',false,${'s'.repeat(24)},1000,${at(7100)}::timestamptz)`;
      const nextOnAir = await reads([bot.id], 7300);
      await fixture.sql`update utterances set complete=true where id=${'y'.repeat(24)}`;
      assert({
        given:
          'a bot peer heard at 7300 ms, inside a phrase that began at 7100 ms, 100 ms after their earlier line ended',
        should: 'wait until that phrase is closed, then find it',
        actual: { nextOnAir, closed: await reads([bot.id], 7300) },
        expected: { nextOnAir: 'pending', closed: 'line' },
      });
      await assertRejects({
        given: 'a wrong claim token',
        should: 'refuse the read',
        actual: () =>
          operations.readPeerLine(
            claim.scope,
            'x'.repeat(43),
            [peer.id],
            at(0),
          ),
        code: 'AUTHORIZATION',
      });
      await assertRejects({
        given: 'an instant that is not a time',
        should: 'refuse the read',
        actual: () =>
          operations.readPeerLine(claim.scope, claim.token, [peer.id], 'soon'),
        code: 'VALIDATION',
      });
    },
    {
      beforeStart: async (fixture, roundId) => {
        peer = await createBotSeat(fixture, roundId, 'negative');
        bot = await createBotSeat(fixture, roundId, 'negative', 1);
      },
    },
  );
});
