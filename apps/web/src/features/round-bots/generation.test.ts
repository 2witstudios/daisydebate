import { assert, setupRitewayBun, test } from 'riteway/bun';
import { refuseCapacity } from '@daisy/db/testing';
import { createBotGeneration, POINT_LINE_MAX_TOKENS } from './generation';
import { inertWaits } from '../../lib/manual-waits.test-support';
import { scope } from './bot-scope.test-support';
setupRitewayBun();

/** Synthesizes one phrase through a generation over the given store and a fixed voice. */
const synthesizeOne = (
  store: Parameters<typeof createBotGeneration>[0]['store'],
  line?: 'point',
) =>
  createBotGeneration({
    store,
    voice: () =>
      ({
        speakPcm: async () => ({
          pcm: new Int16Array(240),
          sampleRate: 24000,
          channels: 1,
          characters: 4,
        }),
      }) as never,
    withProvider: (_signal, work) => work(),
    nowMs: () => 0,
    waits: inertWaits,
    stallMs: 1000,
    maxTokens: 100,
    reasoning: 'none',
  }).synthesize(
    scope,
    'token',
    'p'.repeat(24),
    'One.',
    new AbortController().signal,
    line,
  );

test('a refused settlement retried records the received usage once', async () => {
  const finished: string[] = [];
  let verifications = 0;
  const answer = await synthesizeOne({
    beginRoundBotGeneration: (async () => ({
      execution: 'execution',
      model: 'model',
      profile: { voice: 'voice' },
      round: { segments: [] },
    })) as never,
    finishRoundBotGeneration: async (_scope, _execution, outcome) => {
      finished.push(outcome);
    },
    verifyRoundBotPublication: async () => {
      if (++verifications === 1) throw refuseCapacity();
      return {
        segmentDueAt: '2026-10-23T10:01:00.000Z',
        now: new Date(0).toISOString(),
      };
    },
    verifyRoundBotPoint: async () => undefined,
  });
  const first = await answer.settle().then(
    () => 'settled',
    () => 'refused',
  );
  await answer.settle();
  assert({
    given:
      'a synthesized phrase whose first settlement is refused at verification, then settled again',
    should: 'record the received usage once and verify twice',
    actual: { first, finished, verifications },
    expected: { first: 'refused', finished: ['received'], verifications: 2 },
  });
});

/** A language generation over a voice the test streams by hand. */
function streamedGeneration(
  options: {
    readonly budget?: () => void;
    /** How many times the usage record is refused before it lands. */
    readonly refuseRecord?: number;
    readonly reasoning?: 'none' | 'low';
  } = {},
) {
  let refusals = options.refuseRecord ?? 0;
  const pauses: number[] = [];
  const signals: AbortSignal[] = [];
  /** The stall watches now armed. */
  const watches: { run: () => void; ms: number }[] = [];
  let clock = 0;
  /**
   * A stall watch (`stallMs` long) stays armed until it is run or
   * cancelled; any other wait is a pause between usage records, recorded
   * and over at once.
   */
  const waitUntilMs = (dueMs: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      const ms = dueMs - clock;
      if (ms !== 9000) {
        pauses.push(ms);
        return resolve();
      }
      if (signal?.aborted) return resolve();
      const watch = {
        ms,
        run: () => {
          clock = Math.max(clock, dueMs);
          end();
        },
      };
      const end = () => {
        const at = watches.indexOf(watch);
        if (at >= 0) watches.splice(at, 1);
        resolve();
      };
      signal?.addEventListener('abort', end, { once: true });
      watches.push(watch);
    });
  const finished: string[] = [];
  const requests: Record<string, unknown>[] = [];
  let hear: (text: string) => void = () => undefined;
  const answer = Promise.withResolvers<{
    text: string;
    finish: 'stop';
    refused: boolean;
    promptTokens: number;
    completionTokens: number;
  }>();
  const generation = createBotGeneration({
    store: {
      beginRoundBotGeneration: (async () => ({
        execution: 'execution',
        model: 'model',
        profile: { name: 'Bot', persona: '', difficulty: 'easy' },
        seat: { seat: { kind: 'side', side: 'affirmative', slot: 0 } },
        utterances: [],
        round: {
          resolution: 'Resolved.',
          participants: [],
          rules: {
            segments: [
              {
                key: 'AC',
                label: 'Constructive',
                speak: {
                  rights: 'one',
                  seat: { kind: 'side', side: 'affirmative', slot: 0 },
                },
              },
            ],
          },
          segments: [
            {
              id: scope.segmentId,
              type: 'speech',
              rulesSegmentKey: 'AC',
              startedAt: new Date(0).toISOString(),
              durationMs: 60000,
              returnedMs: 0,
            },
          ],
        },
      })) as never,
      finishRoundBotGeneration: async (_scope, _execution, outcome, usage) => {
        if (refusals-- > 0) throw refuseCapacity();
        finished.push(`${outcome}:${usage.outputTokens}`);
      },
      verifyRoundBotPublication: (async () => undefined) as never,
      verifyRoundBotPoint: async () => undefined,
    },
    voice: () =>
      ({
        completeStreamed: async (
          request: Record<string, unknown>,
          onText: (text: string) => void,
        ) => {
          requests.push(request);
          hear = onText;
          const signal = request['signal'] as AbortSignal;
          signals.push(signal);
          // As the real adapter does: a call aborted mid-stream rejects.
          signal.addEventListener('abort', () =>
            answer.reject(new Error('aborted')),
          );
          return answer.promise;
        },
      }) as never,
    withProvider: async (_signal, work) => {
      options.budget?.();
      return work();
    },
    nowMs: () => 1000,
    waits: {
      nowMs: () => clock,
      waitUntilMs,
      sleep: (ms, signal) => waitUntilMs(clock + Math.max(0, ms), signal),
    },
    stallMs: 9000,
    maxTokens: 100,
    reasoning: options.reasoning ?? 'none',
  });
  const generate = (
    to: Parameters<typeof generation.generate>[3] = { kind: 'opening' },
  ) => generation.generate(scope, 'token', new AbortController().signal, to);
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    generate,
    finished,
    requests,
    pauses,
    signals,
    watches,
    settle,
    hear: (text: string) => hear(text),
    answer,
  };
}

test('a speech answer opens with its first sentence and records its usage once, at its end', async () => {
  const { generate, finished, requests, hear, answer, settle } =
    streamedGeneration();
  const opening = generate();
  await settle();
  hear('Thank you, judge. I st');
  const opened = await opening;
  assert({
    given: 'a streamed answer whose first sentence has been written',
    should:
      'open with that phrase, ask for no reasoning and record no usage yet',
    actual: [
      opened.value.phrases.ready(0),
      opened.value.phrases.ended(),
      requests[0]?.['reasoning'],
      finished,
    ],
    expected: ['Thank you, judge.', false, 'none', []],
  });
  hear('and firmly against it.');
  answer.resolve({
    text: 'Thank you, judge. I stand firmly against it.',
    finish: 'stop',
    refused: false,
    promptTokens: 12,
    completionTokens: 9,
  });
  await settle();
  await opened.close();
  await opened.close();
  assert({
    given: 'the stream ending, then its close asked twice',
    should: 'give the rest as the second phrase and record received usage once',
    actual: [
      opened.value.phrases.ready(1),
      opened.value.phrases.ended(),
      opened.value.phrases.cutBy(),
      finished,
    ],
    expected: ['I stand firmly against it.', true, null, ['received:9']],
  });
});

test('a language answer asks for the reasoning effort its policy names', async () => {
  const { generate, requests, hear, settle } = streamedGeneration({
    reasoning: 'low',
  });
  const opening = generate();
  await settle();
  hear('Thank you, judge. I st');
  await opening;
  assert({
    given:
      'a bot policy naming low reasoning, for a model that refuses none (ISSUE-1460)',
    should: 'send low, never none',
    actual: requests[0]?.['reasoning'],
    expected: 'low',
  });
});

test('a point’s line asks for a few tokens, the speech for its own (BOTI-3, BOTI-4)', async () => {
  const { generate, requests, hear, settle } = streamedGeneration();
  const question = generate({ kind: 'point-question' });
  await settle();
  hear('Is that not so? And');
  await question;
  const opening = generate();
  await settle();
  hear('Thank you, judge. I st');
  await opening;
  assert({
    given: 'an opponent’s question, then a speech',
    should:
      'bound the question to a point line’s tokens and leave the speech its own',
    actual: requests.map((request) => request['maxTokens']),
    expected: [POINT_LINE_MAX_TOKENS, 100],
  });
});

test('a stream that breaks leaves its whole sentences standing; one that never starts is a failed call', async () => {
  const broken = streamedGeneration();
  const opening = broken.generate();
  await broken.settle();
  broken.hear('One. Two is whole. Three is unfini');
  const opened = await opening;
  broken.answer.reject(new Error('connection reset'));
  await broken.settle();
  assert({
    given: 'a stream that breaks mid-sentence after two whole sentences',
    should:
      'keep the whole sentences, drop the fragment, and settle the call unknown',
    actual: [
      opened.value.phrases.ready(0),
      opened.value.phrases.ready(1),
      await opened.value.phrases.at(2),
      opened.value.phrases.cutBy() !== null,
      broken.finished,
    ],
    expected: ['One.', 'Two is whole.', null, true, ['unknown:0']],
  });
  const unreachable = streamedGeneration();
  const failing = unreachable.generate();
  await unreachable.settle();
  unreachable.answer.reject(new Error('connection reset'));
  const refused = streamedGeneration({
    budget: () => {
      throw refuseCapacity();
    },
  });
  assert({
    given:
      'a stream that fails before any sentence, and a call refused before dispatch',
    should: 'reject both, settling only the dispatched one',
    actual: [
      await failing.then(
        () => 'opened',
        () => 'failed',
      ),
      unreachable.finished,
      await refused.generate().then(
        () => 'opened',
        () => 'refused',
      ),
      refused.finished,
    ],
    expected: ['failed', ['unknown:0'], 'refused', []],
  });
});

test('a refused usage record settles by itself, with no close asked', async () => {
  const { generate, finished, pauses, hear, answer, settle } =
    streamedGeneration({ refuseRecord: 2 });
  const opening = generate();
  await settle();
  hear('One. ');
  await opening;
  answer.resolve({
    text: 'One.',
    finish: 'stop',
    refused: false,
    promptTokens: 3,
    completionTokens: 2,
  });
  for (let i = 0; i < 5; i++) await settle();
  assert({
    given:
      'a stream that ends while the pool refuses its usage record twice, and a speaker that never closes the answer',
    should: 'ask again after 200 and 400 ms and record the usage once',
    actual: [pauses, finished],
    expected: [[200, 400], ['received:2']],
  });
});

test('an abandoned answer stops its stream and still settles what it cost', async () => {
  const { generate, finished, signals, hear, settle } = streamedGeneration();
  const opening = generate();
  await settle();
  hear('One. Two is unfini');
  const opened = await opening;
  const before = signals[0]?.aborted;
  opened.abandon();
  for (let i = 0; i < 3; i++) await settle();
  assert({
    given: 'an answer still being written when it is abandoned',
    should:
      'abort the provider call, end the source at its last whole sentence and settle the call unknown',
    actual: [
      before,
      signals[0]?.aborted,
      opened.value.phrases.ended(),
      await opened.value.phrases.at(1),
      finished,
    ],
    expected: [false, true, true, null, ['unknown:0']],
  });
});

test('a language stream is stopped when it goes quiet, not for being long', async () => {
  const { generate, finished, watches, hear, settle } = streamedGeneration();
  const opening = generate();
  await settle();
  hear('One. ');
  const opened = await opening;
  hear('Two. ');
  assert({
    given: 'a stream that keeps writing',
    should: 'keep one stall watch armed, re-armed by each piece of text',
    actual: watches.map((watch) => watch.ms),
    expected: [9000],
  });
  watches[0]?.run();
  for (let i = 0; i < 3; i++) await settle();
  assert({
    given: 'no text for the stall time',
    should: 'stop the stream, keep its whole sentences and settle it unknown',
    actual: [
      opened.value.phrases.ended(),
      opened.value.phrases.ready(1),
      finished,
    ],
    expected: [true, 'Two.', ['unknown:0']],
  });
});

test('a stream that stalls before its first phrase is a provider failure, not a cancellation', async () => {
  const { generate, finished, watches, settle } = streamedGeneration();
  const opening = generate().then(
    () => 'opened',
    (error: unknown) => (error as { code?: string }).code,
  );
  await settle();
  watches[0]?.run();
  assert({
    given: 'a response that begins and then writes nothing for the stall time',
    should:
      'fail the call as INFRASTRUCTURE, so the speaker spends an attempt, and settle it unknown',
    actual: [await opening, finished],
    expected: ['INFRASTRUCTURE', ['unknown:0']],
  });
});

test('a point’s voice settles under the point’s window, never the floor (BOTI-3, BOTI-4)', async () => {
  const verified: string[] = [];
  const answer = await synthesizeOne(
    {
      beginRoundBotGeneration: (async () => ({
        execution: 'execution',
        model: 'model',
        profile: { voice: 'voice' },
        round: { segments: [] },
      })) as never,
      finishRoundBotGeneration: async () => undefined,
      verifyRoundBotPublication: async () => {
        verified.push('floor');
        throw refuseCapacity();
      },
      verifyRoundBotPoint: async () => {
        verified.push('point');
      },
    },
    'point',
  );
  const settled = await answer.settle().then(
    () => 'settled',
    () => 'refused',
  );
  assert({
    given: 'an opponent’s question voiced while another seat holds the floor',
    should: 'settle under the point’s own window, never asking for the floor',
    actual: { settled, verified },
    expected: { settled: 'settled', verified: ['point'] },
  });
});
