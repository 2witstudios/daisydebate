import { virtualClock } from '@daisy/clock/testing';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createOpenRouter } from './openrouter';
import { roundDebaterMessages } from './round-debater';
import {
  OPENROUTER_E2E_PLACEHOLDER,
  STUB_POINT_QUESTION,
  STUB_POINT_REPLY,
  withOpenRouterStub,
} from './testing';
setupRitewayBun();

const stubbed = createOpenRouter({
  waits: virtualClock(),
  apiKey: OPENROUTER_E2E_PLACEHOLDER,
  fetch: withOpenRouterStub(OPENROUTER_E2E_PLACEHOLDER, () =>
    Promise.reject(new Error('the stub let a call reach the network')),
  ),
});

test('stubbed bot speech is PCM the real adapter accepts', async () => {
  const speech = await stubbed.speakPcm({
    model: 'deepgram/aura-2',
    voice: 'aura-2-thalia-en',
    text: 'One.',
  });
  assert({
    given: 'a PCM speech request answered by the OpenRouter stub',
    should: 'return three seconds of 24 kHz mono PCM',
    actual: [speech.sampleRate, speech.channels, speech.pcm.length],
    expected: [24000, 1, 72000],
  });
});

test('a stubbed bot answer streams as the real adapter reads it', async () => {
  const heard: string[] = [];
  const answer = await stubbed.completeStreamed(
    { model: 'm', messages: [], maxTokens: 10 },
    (text) => heard.push(text),
  );
  assert({
    given: 'a streamed completion answered by the OpenRouter stub',
    should: 'arrive in pieces, whole, with its token usage',
    actual: [
      heard.length > 1,
      heard.join('') === answer.text,
      answer.completionTokens,
    ],
    expected: [true, true, 5],
  });
});

test('a stubbed point of information is one sentence, its question or its reply (BOTI-3, BOTI-4)', async () => {
  const point = async (
    line: NonNullable<Parameters<typeof roundDebaterMessages>[0]['point']>,
  ) =>
    (
      await stubbed.completeStreamed(
        {
          model: 'm',
          messages: roundDebaterMessages({
            resolution: 'Cities should fund transit',
            side: 'negative',
            slot: 0,
            persona: 'A debater.',
            difficulty: null,
            segment: {
              name: 'AC',
              label: 'Affirmative constructive',
              type: 'speech',
              side: 'affirmative',
              durationMs: 60_000,
            },
            point: line,
            transcript: [],
          }),
          maxTokens: 10,
        },
        () => undefined,
      )
    ).text;
  assert({
    given:
      'the debater prompt for an opponent’s question and for a speaker’s reply',
    should: 'answer each with its own one sentence',
    actual: [
      await point({ line: 'question', maxWords: 15 }),
      await point({
        line: 'reply',
        maxWords: 20,
        holder: { side: 'affirmative', slot: 0 },
      }),
    ],
    expected: [STUB_POINT_QUESTION, STUB_POINT_REPLY],
  });
});
