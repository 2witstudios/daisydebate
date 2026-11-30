import { createAppError } from '@daisy/errors';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { scope } from './bot-scope.test-support';
import { createPhraseSource } from './phrase-source';
import { createPointLineVoice } from './point-line-voice';

setupRitewayBun();

/**
 * A generation as the real one behaves: an answer abandoned before it
 * settles is refused as cancelled; its usage is recorded on close, once.
 */
const fakeGeneration = (
  text: string,
  recording: () => Promise<void> = async () => undefined,
) => {
  const calls: string[] = [];
  const generate = async () => {
    const producer = createPhraseSource();
    let abandoned = false;
    let closed = false;
    producer.push([text, 'And another thing.']);
    producer.end();
    return {
      value: { phrases: producer.source },
      settle: async () => {
        calls.push('settle language');
        if (abandoned) throw createAppError('CONFLICT', 'Generation cancelled');
      },
      close: async () => {
        if (!closed) calls.push('record language usage');
        closed = true;
        await recording();
      },
      abandon: () => {
        abandoned = true;
      },
    };
  };
  const synthesize = async (
    _scope: unknown,
    _token: unknown,
    phraseId: string,
    said: string,
    _signal: unknown,
    line: 'point',
  ) => {
    calls.push(`voice "${said}" as a ${line} line`);
    return {
      value: {
        scope,
        token: 't',
        phraseId,
        text: said,
        pcm: new Int16Array(240),
        sampleRate: 24000 as const,
        channels: 1 as const,
      },
      settle: async () => {
        calls.push('settle voice');
      },
    };
  };
  return { calls, generate, synthesize };
};

describe('createPointLineVoice (BOTI-3, BOTI-4)', () => {
  test('a point line is settled and recorded, never refused as cancelled', async () => {
    const generation = fakeGeneration('Is that not a contradiction?');
    const voice = createPointLineVoice({
      generate: generation.generate,
      synthesize: generation.synthesize,
      nextId: () => 'v'.repeat(24),
      failed: () => undefined,
    });
    const job = await voice.line(
      { scope, token: 't' },
      { kind: 'point-question' },
      new AbortController().signal,
    );
    assert({
      given: 'a question answered with more than one sentence',
      should:
        'settle the answer, record its usage once, and voice only its first sentence as a point line',
      actual: { text: job?.text, calls: generation.calls },
      expected: {
        text: 'Is that not a contradiction?',
        calls: [
          'settle language',
          'record language usage',
          'voice "Is that not a contradiction?" as a point line',
          'settle voice',
        ],
      },
    });
  });

  /** Whether `pending` settled once every turn not waiting on anything has run. */
  const settledSoon = async <T>(pending: Promise<T>) => {
    let settled: { readonly value: T } | null = null;
    void pending.then((value) => {
      settled = { value };
    });
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    return settled as { readonly value: T } | null;
  };

  test('a line is said once voiced, while its answer still streams', async () => {
    const recorded = Promise.withResolvers<void>();
    const generation = fakeGeneration(
      'Is that not so?',
      () => recorded.promise,
    );
    const voice = createPointLineVoice({
      generate: generation.generate,
      synthesize: generation.synthesize,
      nextId: () => 'v'.repeat(24),
      failed: () => undefined,
    });
    const line = await settledSoon(
      voice.line(
        { scope, token: 't' },
        { kind: 'point-question' },
        new AbortController().signal,
      ),
    );
    const drained = await settledSoon(voice.drain());
    recorded.resolve();
    assert({
      given: 'an answer whose stream has not ended after its first sentence',
      should:
        'hand back the voiced line at once, and leave its usage record for the claim’s stop to await',
      actual: { text: line?.value?.text, drainedEarly: drained !== null },
      expected: { text: 'Is that not so?', drainedEarly: false },
    });
    assert({
      given: 'its usage recorded at last',
      should: 'let the claim’s stop finish',
      actual: await voice.drain().then(() => 'drained'),
      expected: 'drained',
    });
  });

  test('a refused usage record never discards a voiced line', async () => {
    const refusal = createAppError('INFRASTRUCTURE', 'record refused');
    const generation = fakeGeneration('It is.', async () => {
      throw refusal;
    });
    const failures: [unknown, string][] = [];
    const voice = createPointLineVoice({
      generate: generation.generate,
      synthesize: generation.synthesize,
      nextId: () => 'v'.repeat(24),
      failed: (error, stage) => failures.push([error, stage]),
    });
    const job = await voice.line(
      { scope, token: 't' },
      { kind: 'point-reply', holder: 'peer' },
      new AbortController().signal,
    );
    await voice.drain();
    assert({
      given: 'a reply voiced and settled whose usage record is refused',
      should: 'still hand back the line, and report the refusal once',
      actual: { text: job?.text, failures },
      expected: { text: 'It is.', failures: [[refusal, 'record']] },
    });
  });
});
