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
const fakeGeneration = (text: string) => {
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
});
