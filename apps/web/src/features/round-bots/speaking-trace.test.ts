import { assert, setupRitewayBun, test } from 'riteway/bun';
import { traceCorpus } from './bot-corpus.test-support';

setupRitewayBun();

/** The speaker's timing trace over one scripted round, as `operation:milliseconds@instant`. */
const tracesOf = async (
  script: Parameters<typeof traceCorpus>[0],
): Promise<readonly string[]> => (await traceCorpus(script)).traces;

test('an answer is traced from the peer’s last word to its first audio', async () => {
  assert({
    given:
      'a question that ended 900 ms after its last word, an answer whose first phrase takes 300 ms to write and 200 ms to voice',
    should:
      'trace the wait for the phrase, the wait for its voice, and 1400 ms from the last word to the audio being asked for',
    actual: await tracesOf({
      kind: 'speaker',
      name: 'traced answer',
      segment: 'cross_ex',
      opensExchange: false,
      answers: [{ phrases: [{ text: 'One.', ms: 120 }], delayMs: 300 }],
      voices: { 'One.': [{ delayMs: 200 }] },
      steps: [{ peer: 'end-of-turn' }, { advance: 3000 }],
    }),
    expected: [
      'answer.language:300@300',
      'answer.voice:200@500',
      'answer.started:1400@500',
    ],
  });
});

test('a turn the seat opens is traced from when it began, and a talk-over by how long it kept the bot quiet', async () => {
  assert({
    given:
      'the asking seat’s first question, talked over 200 ms in by a sound that ends 300 ms later and that capture finds no words in 900 ms after that',
    should:
      'trace its start from the turn’s own beginning, and the 1200 ms it stayed quiet before it went on',
    actual: await tracesOf({
      kind: 'speaker',
      name: 'traced opening',
      segment: 'cross_ex',
      answers: [
        {
          phrases: [
            { text: 'One.', ms: 120 },
            { text: 'Two.', ms: 260 },
            { text: 'Three.', ms: 80 },
          ],
        },
      ],
      steps: [
        { wake: true },
        { advance: 200 },
        { peer: 'barge-in' },
        { advance: 300 },
        { peer: 'end-of-turn', spokeForMs: 300, wordless: true },
        { advance: 3000 },
      ],
    }),
    expected: [
      'answer.language:0@0',
      'answer.voice:0@0',
      'answer.started:0@0',
      'answer.resumed:1200@1400',
    ],
  });
});

test('a sound with no words and a pass are traced as nothing said', async () => {
  assert({
    given: 'a respondent hearing a cough, then words that ask nothing of it',
    should: 'trace only the pass’s language call, and no audio',
    actual: await tracesOf({
      kind: 'speaker',
      name: 'traced pass',
      segment: 'cross_ex',
      opensExchange: false,
      answers: [{ phrases: [], pass: true, delayMs: 150 }],
      steps: [
        { peer: 'end-of-turn', spokeForMs: 300, wordless: true },
        { advance: 1000 },
        { peer: 'end-of-turn' },
        { advance: 1000 },
      ],
    }),
    expected: ['answer.language:150@1150'],
  });
});
