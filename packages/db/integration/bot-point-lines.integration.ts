import { requireTestServices } from '@daisy/config';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { isFinalBotSpeechRefusal } from '../src/bot-publication';
import { MAX_POINT_LINES } from '../src/bot-point-lines';
import { withGeneration } from './bot-generation.test-support';
import { createBotSeat } from './bot-publication.test-support';
setupRitewayBun();
requireTestServices(process.env);

/** A point of information taken in one-speaker speeches, granted by the speaker. */
const pointPolicy = {
  kind: 'poi',
  from: 'other-side',
  in: 'one-speaker-speeches',
  except: [],
  grant: 'speaker',
  clock: 'runs',
  maxDurationMs: 15_000,
  protectedStartMs: 0,
  protectedEndMs: 0,
  requestLapseMs: 10_000,
  requestCooldownMs: 5_000,
};

test('a point’s line is bought only for a seat with a part in a speech’s points, at most four per seat per speech (BOTI-3, BOTI-4)', async () => {
  await withGeneration(async ({ fixture, target, operations }) => {
    const outcome = async (
      claim: Awaited<ReturnType<typeof operations.claimWorker>>,
      request: Parameters<typeof operations.beginGeneration>[2],
    ) => {
      try {
        await operations.beginGeneration(claim.scope, claim.token, request);
        return 'admitted';
      } catch (error) {
        return isFinalBotSpeechRefusal(error) ? 'final' : 'refused';
      }
    };
    const point = { kind: 'language', line: 'point' } as const;
    // A Round taking no points: the seat has no part, whatever its fact says.
    await fixture.sql`update rounds set bot_interjections=true where id=${target.roundId}`;
    const before = await operations.claimWorker(target);
    const noPart = await outcome(before, point);
    // The same Round taking points, its fact on: the bot owns the speech.
    await fixture.sql`update rounds set rules_snapshot=jsonb_set(rules_snapshot,'{interaction,interjections}',(${JSON.stringify([pointPolicy])}::text)::jsonb) where id=${target.roundId}`;
    await fixture.sql`update round_bot_publications set lease_expires_at=clock_timestamp()-interval '1 second' where round_id=${target.roundId}`;
    const claim = await operations.claimWorker(target);
    const lines = [];
    for (let line = 0; line <= MAX_POINT_LINES; line += 1)
      lines.push(await outcome(claim, point));
    const voice = await outcome(claim, {
      kind: 'tts',
      characters: 2,
      line: 'point',
    });
    assert({
      given:
        'a point’s line asked for in a Round taking no points, then five in a Round taking them, then a point’s voice',
      should:
        'refuse the first as final, admit four lines and refuse the fifth as final, and leave the voice to the spoken budget',
      actual: { noPart, lines, voice, part: claim.record.point?.role },
      expected: {
        noPart: 'final',
        lines: ['admitted', 'admitted', 'admitted', 'admitted', 'final'],
        voice: 'admitted',
        part: 'owner',
      },
    });
  });
});

test('an opponent with no floor buys its point question and its voice and settles both, each usage recorded once (BOTI-4)', async () => {
  let opponent: Awaited<ReturnType<typeof createBotSeat>>;
  await withGeneration(
    async ({ fixture, target, operations }) => {
      await fixture.sql`update rounds set bot_interjections=true, rules_snapshot=jsonb_set(rules_snapshot,'{interaction,interjections}',(${JSON.stringify([pointPolicy])}::text)::jsonb) where id=${target.roundId}`;
      // The other side's bot, in the speech the first seat holds the floor of.
      const claim = await operations.claimWorker({
        ...target,
        roundParticipantId: opponent.id,
      });
      const floor = await operations
        .verifyBotPublication(claim.scope, claim.token)
        .then(
          () => 'held',
          () => 'not held',
        );
      await operations.verifyBotPoint(claim.scope, claim.token);
      const question = await operations.beginGeneration(
        claim.scope,
        claim.token,
        { kind: 'language', line: 'point' },
      );
      const asked = { inputTokens: 30, outputTokens: 12, characters: 0 };
      await operations.finishGeneration(
        claim.scope,
        question.execution,
        'received',
        asked,
      );
      // A settlement asked again (its answer lost) lands once.
      await operations.finishGeneration(
        claim.scope,
        question.execution,
        'received',
        asked,
      );
      await operations.verifyBotPoint(claim.scope, claim.token);
      const voice = await operations.beginGeneration(claim.scope, claim.token, {
        kind: 'tts',
        characters: 2,
        line: 'point',
      });
      await operations.finishGeneration(
        claim.scope,
        voice.execution,
        'received',
        {
          inputTokens: 0,
          outputTokens: 0,
          characters: 2,
        },
      );
      await operations.verifyBotPoint(claim.scope, claim.token);
      const runs = await fixture.sql<
        {
          kind: string;
          line: string | null;
          outcome: string;
          output_tokens: number;
          characters: number;
          ended: boolean;
        }[]
      >`select kind, configuration_snapshot->>'line' as line,
          configuration_snapshot->>'providerOutcome' as outcome,
          output_tokens, characters, ended_at is not null as ended
        from agent_runs
        where round_participant_id=${opponent.id} and configuration_snapshot ? 'parentAgentRunId'
        order by started_at`;
      assert({
        given:
          'an opponent bot with no floor buying its point question, settling it twice, then voicing it',
        should:
          'never hold the floor, yet buy and settle both under the point’s window, recording each usage once',
        actual: { floor, runs },
        expected: {
          floor: 'not held',
          runs: [
            {
              kind: 'speech',
              line: 'point',
              outcome: 'received',
              output_tokens: 12,
              characters: 0,
              ended: true,
            },
            {
              kind: 'tts',
              line: null,
              outcome: 'received',
              output_tokens: 0,
              characters: 2,
              ended: true,
            },
          ],
        },
      });
    },
    {
      beforeStart: async (fixture, roundId) => {
        opponent = await createBotSeat(fixture, roundId, 'negative');
      },
    },
  );
});
