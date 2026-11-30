import { requireTestServices } from '@daisy/config';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { isFinalBotSpeechRefusal } from '../src/bot-publication';
import { MAX_POINT_LINES } from '../src/bot-point-lines';
import { withGeneration } from './bot-generation.test-support';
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
