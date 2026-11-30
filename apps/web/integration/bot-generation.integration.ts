import { hostWaits } from '@daisy/worker/host';
import { virtualClock } from '@daisy/clock/testing';
import { requireTestServices } from '@daisy/config';
import { createOpenRouter } from '@daisy/ai-voice';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { assertRejects } from '@daisy/errors/testing';
import { createBotGeneration } from '../src/features/round-bots/generation';
import { createProviderBudget } from '../src/server/provider-budget';
import { withRoomRuntime } from './round-runtime.test-support';
import { createId } from '@paralleldrive/cuid2';
import {
  opponentPointSpeech,
  opponentSpeech,
  botControlOptions,
} from './bot-control.test-support';
setupRitewayBun();
requireTestServices(process.env);
test('actual generation caller refuses opponent speech without dispatch or transcript credit', async () => {
  let calls = 0;
  await withRoomRuntime(async (f) => {
    const { roundId, claim } = await opponentSpeech(f);
    const generation = createBotGeneration({
      store: f.store,
      voice: () =>
        createOpenRouter({
          apiKey: 'unused-test-capability',
          waits: hostWaits,
          fetch: async () => {
            calls++;
            throw Error('must not dispatch');
          },
        }),
      withProvider: createProviderBudget(1),
      nowMs: () => Date.now(),
      // Time that never moves: generation refuses before any wait.
      waits: virtualClock(),
      stallMs: 1000,
      maxTokens: { speech: 1000, cross_ex: 1000 },
      reasoning: 'none',
    });
    await assertRejects({
      given: 'actual generation on the opponent actual speech',
      should: 'refuse before a provider call',
      actual: () =>
        generation.generate(
          claim.scope,
          claim.token,
          AbortSignal.timeout(5000),
          { kind: 'opening' },
          { segmentType: 'speech', heard: true },
        ),
      code: 'CONFLICT',
    });
    const [state] =
      await f.sql`select (select coalesce(sum(requests),0)::int from agent_runs where round_participant_id=${claim.scope.roundParticipantId}) requests,(select count(*)::int from utterances where round_id=${roundId}) lines`;
    assert({
      given: 'refused real feature generation',
      should: 'preserve zero requests and zero transcript lines',
      actual: [calls, state.requests, state.lines],
      expected: [0, 0, 0],
    });
  }, botControlOptions);
});

/** The bot control fixture with a voice configured, so a voice reaches the provider. */
const voicedBotControlOptions = {
  ...botControlOptions,
  botPublication: {
    ...botControlOptions.botPublication,
    ttsModel: 'explicit-voice',
    speechBudget: 10_000,
  },
};

test('an opponent prepares its point question and its voice before it holds any floor, only where its Round’s bots interject (BOTI-4)', async () => {
  let calls = 0;
  await withRoomRuntime(async (f) => {
    const { roundId, claim } = await opponentPointSpeech(f);
    const generation = createBotGeneration({
      store: f.store,
      voice: () =>
        createOpenRouter({
          apiKey: 'unused-test-capability',
          waits: hostWaits,
          fetch: async () => {
            calls++;
            throw Error('the provider is not called in this test');
          },
        }),
      withProvider: createProviderBudget(1),
      nowMs: () => Date.now(),
      waits: virtualClock(),
      stallMs: 1000,
      maxTokens: { speech: 1000, cross_ex: 1000 },
      reasoning: 'none',
    });
    const signal = () => AbortSignal.timeout(5000);
    /** Whether a request reached the provider: never when its window refused it. */
    const reached = async (request: () => Promise<unknown>) => {
      const before = calls;
      await request().catch(() => undefined);
      return calls > before;
    };
    const question = () =>
      generation.generate(
        claim.scope,
        claim.token,
        signal(),
        { kind: 'point-question' },
        { segmentType: 'speech', heard: true },
      );
    const voice = () =>
      generation.synthesize(
        claim.scope,
        claim.token,
        createId(),
        'Does your model survive a recession?',
        signal(),
        'point',
      );
    const turn = () =>
      generation.generate(
        claim.scope,
        claim.token,
        signal(),
        { kind: 'opening' },
        { segmentType: 'speech', heard: true },
      );
    const off = [await reached(question), await reached(voice)];
    await f.sql`update rounds set bot_interjections=true where id=${roundId}`;
    const on = [
      await reached(question),
      await reached(voice),
      await reached(turn),
    ];
    assert({
      given:
        'an opponent bot with no floor in the other side’s speech, asking for its point question, its voice and its own turn, with its Round’s fact off and then on',
      should:
        'refuse the point lines before any provider call while bots do not interject, then admit them to the provider, and always refuse the turn',
      actual: { off, on },
      expected: { off: [false, false], on: [true, true, false] },
    });
  }, voicedBotControlOptions);
});
