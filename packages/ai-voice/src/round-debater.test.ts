import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  isPass,
  roundDebaterMessages,
  type CrossExTurn,
} from './round-debater';
setupRitewayBun();

type Input = Parameters<typeof roundDebaterMessages>[0];
/** The task a seat of the affirmative is given in a cross-examination led by `asking`. */
const crossEx = (
  asking: 'affirmative' | 'negative',
  more: {
    readonly turn?: CrossExTurn;
    readonly heard?: boolean;
    readonly durationMs?: number;
    readonly difficulty?: Input['difficulty'];
  } = {},
) =>
  roundDebaterMessages({
    resolution: 'Resolved: libraries matter',
    side: 'affirmative',
    slot: 0,
    persona: 'Speak clearly.',
    difficulty: more.difficulty ?? null,
    segment: {
      name: 'CX1',
      label: 'Cross-examination',
      type: 'cross_ex',
      side: asking,
      durationMs: more.durationMs ?? 90_000,
      turn: more.turn ?? 'reply',
      heard: more.heard ?? true,
    },
    transcript: [],
  })[1]!.content;

test('shared Round prompt preserves each seat and incomplete captured evidence', () => {
  const messages = roundDebaterMessages({
    resolution: 'Resolved: public libraries should stay open later',
    side: 'negative',
    slot: 2,
    persona: 'Speak clearly and respectfully.',
    difficulty: null,
    segment: {
      name: 'CX1',
      label: 'Cross examination',
      type: 'cross_ex',
      side: 'negative',
      durationMs: 30000,
      turn: 'reply',
      heard: true,
    },
    transcript: [
      {
        side: 'affirmative',
        slot: 1,
        segment: 'AC',
        text: 'Libraries support night workers.',
        complete: true,
      },
      {
        side: 'negative',
        slot: 1,
        segment: 'NC',
        text: 'Staffing costs',
        complete: false,
      },
      {
        side: 'negative',
        slot: 2,
        segment: 'CX1',
        text: 'What cost evidence supports',
        complete: true,
        interrupted: true,
      },
    ],
  });
  assert({
    given: 'multiple real seats including an incomplete capture and a cut line',
    should:
      'retain seat distinctions and limitations without guessing an asker or human identity',
    actual: [
      messages.length,
      messages[0]?.content.includes('Speak clearly'),
      messages[1]?.content.includes('affirmative seat 1'),
      messages[1]?.content.includes('negative seat 1'),
      messages[1]?.content.includes('incomplete capture'),
      messages[1]?.content.includes(
        '[CX1; negative seat 2; cut off] What cost evidence supports',
      ),
      messages[1]?.content.includes('your side asks'),
    ],
    expected: [2, true, true, true, true, true, true],
  });
});

test('a cross-examination prompt briefs the questioner and the witness differently', () => {
  const asks = crossEx('affirmative');
  const answers = crossEx('negative');
  assert({
    given: 'the asking side, then the other side',
    should:
      'tell the first to ask one short question and control the time, and the second to answer first, briefly, and ask nothing',
    actual: [
      asks.includes('your side asks'),
      asks.includes('you control the time'),
      asks.includes('Ask one question, at most 25 words'),
      asks.includes('About 90 seconds remain'),
      answers.includes('the other side asks'),
      answers.includes('open with the answer itself'),
      answers.includes('at most 35 words'),
      answers.includes('Ask nothing of your own'),
    ],
    expected: [true, true, true, true, true, true, true, true],
  });
  assert({
    given: 'either seat',
    should: 'say that a line of its own that was cut off is not started again',
    actual: [asks, answers].map((task) =>
      task.includes('if yours was, do not start it again'),
    ),
    expected: [true, true],
  });
});

test('each kind of asking turn is briefed for what it follows', () => {
  assert({
    given: 'the first question, a pressed one, and one after two silences',
    should:
      'open without a greeting, press in simpler words, then leave the question for another',
    actual: [
      crossEx('affirmative', { turn: 'open' }).includes(
        'Open with your first question',
      ),
      crossEx('affirmative', { turn: 'press' }).includes(
        'met silence. Ask it again in simpler words',
      ),
      crossEx('affirmative', { turn: 'move-on' }).includes(
        'met silence twice. Leave it',
      ),
      crossEx('affirmative', { turn: 'reply' }).includes('met silence'),
    ],
    expected: [true, true, true, false],
  });
  assert({
    given: 'under twenty seconds left, for a follow-up and for an opening',
    should: 'ask for the single most important question',
    actual: [
      crossEx('affirmative', { durationMs: 15_000 }).includes(
        'single most important question',
      ),
      crossEx('affirmative', { turn: 'open', durationMs: 15_000 }).includes(
        'single most important question',
      ),
      crossEx('affirmative', { durationMs: 60_000 }).includes(
        'single most important question',
      ),
    ],
    expected: [true, true, false],
  });
});

test('a reply may pass, and says so only where passing is allowed', () => {
  assert({
    given: 'a reply for each seat, and the asking seat’s own turns',
    should:
      'offer the pass to a reply, for words that ask nothing or a witness who has not answered, and never to an opening or a pressed question',
    actual: [
      crossEx('negative').includes('reply with exactly PASS'),
      crossEx('negative').includes('When in doubt, answer'),
      crossEx('affirmative').includes('reply with exactly PASS'),
      crossEx('affirmative', { turn: 'open' }).includes('PASS'),
      crossEx('affirmative', { turn: 'press' }).includes('PASS'),
      crossEx('affirmative', { turn: 'move-on' }).includes('PASS'),
    ],
    expected: [true, true, true, false, false, false],
  });
  assert({
    given: 'the pass in any case or punctuation, and replies that are not it',
    should:
      'pass on the capital token wherever it opens the reply, take the word alone in any case only if nothing follows, and say anything else',
    actual: [
      'PASS',
      'PASS - they only said okay.',
      'Pass.',
      ' pass! ',
      'I pass.',
      'Passing.',
      'Passé.',
      'No.',
    ].map(isPass),
    expected: ['pass', 'pass', 'alone', 'alone', false, false, false, false],
  });
});

test('a reply written without the other side’s latest words asks for them', () => {
  assert({
    given: 'a witness and a questioner whose wait for the words ran out',
    should:
      'say the transcript may lack them, and ask to hear them again unless its last line already answers',
    actual: [
      crossEx('negative', { heard: false }).includes(
        'ask them, in a few words, to repeat the question',
      ),
      crossEx('affirmative', { heard: false }).includes(
        'ask them, in a few words, to say it again',
      ),
      crossEx('negative').includes('may not hold their latest words'),
    ],
    expected: [true, true, false],
  });
});

test('difficulty changes how a bot asks and answers', () => {
  const asks = (difficulty: Input['difficulty']) =>
    crossEx('affirmative', { difficulty });
  const answers = (difficulty: Input['difficulty']) =>
    crossEx('negative', { difficulty });
  assert({
    given: 'a beginner and an advanced bot, asking and answering',
    should:
      'have the beginner ask open questions and concede, and the advanced one lead and volunteer nothing',
    actual: [
      asks('beginner').includes('simple, open questions'),
      asks('advanced').includes('leading questions'),
      answers('beginner').includes('concede readily'),
      answers('advanced').includes('volunteer nothing'),
      asks(null).includes('leading questions'),
    ],
    expected: [true, true, true, true, false],
  });
});

test('shared constructive and final speech prompts preserve canonical speech goals', () => {
  const prompt = (name: string) =>
    roundDebaterMessages({
      resolution: 'Resolved: libraries matter',
      side: 'affirmative',
      slot: 0,
      persona: 'Speak clearly.',
      difficulty: 'advanced',
      segment: {
        name,
        label: name,
        type: 'speech',
        side: 'affirmative',
        durationMs: 300000,
      },
      transcript: [],
    })[1]!.content;
  assert({
    given: 'canonical constructive and final rebuttal slots',
    should:
      'preserve the specific argument and voting obligations in shared-Round prompts',
    actual: [
      prompt('AC').includes('two or three clear contentions'),
      prompt('2AR').includes('two or three clear voting issues'),
      prompt('AC').includes('cross-examination'),
    ],
    expected: [true, true, false],
  });
});

test('a point of information asks or answers in one bounded sentence (BOTI-3, BOTI-4)', () => {
  const prompt = (
    side: 'affirmative' | 'negative',
    point: Parameters<typeof roundDebaterMessages>[0]['point'],
  ) =>
    roundDebaterMessages({
      resolution: 'Resolved: libraries matter',
      side,
      slot: 0,
      persona: 'Speak clearly.',
      difficulty: null,
      segment: {
        name: 'AC',
        label: 'Affirmative constructive',
        type: 'speech',
        side: 'affirmative',
        durationMs: 300000,
      },
      ...(point === undefined ? {} : { point }),
      transcript: [],
    })[1]!.content;
  const question = prompt('negative', { line: 'question', maxWords: 15 });
  const reply = prompt('affirmative', {
    line: 'reply',
    maxWords: 20,
    holder: { side: 'negative', slot: 1 },
  });
  assert({
    given: 'an opponent offering a point, and the speaker replying to one',
    should:
      'ask one question of at most 15 words, or answer the holder in one sentence of at most 20, instead of the speech',
    actual: [
      question.includes('one pointed question'),
      question.includes('at most 15 words'),
      reply.includes('from negative seat 1'),
      reply.includes('at most 20 words'),
      reply.includes('Deliver the'),
    ],
    expected: [true, true, true, true, false],
  });
});

test('a restarted speech continues from after its last complete sentence (BOTI-5)', () => {
  const prompt = (continuation: boolean) =>
    roundDebaterMessages({
      resolution: 'Resolved: libraries matter',
      side: 'affirmative',
      slot: 0,
      persona: 'Speak clearly.',
      difficulty: null,
      segment: {
        name: 'AC',
        label: 'Affirmative constructive',
        type: 'speech',
        side: 'affirmative',
        durationMs: 120000,
      },
      continuation,
      transcript: [
        {
          side: 'affirmative',
          slot: 0,
          segment: 'AC',
          text: 'Libraries serve night workers.',
          complete: true,
        },
      ],
    })[1]!.content;
  assert({
    given: 'a speech restarted after its first lines, and one never begun',
    should:
      'ask to continue without repeating, fitting the time left, only for the restarted one',
    actual: [
      prompt(true).includes('Continue the same speech'),
      prompt(true).includes('without repeating any of it'),
      prompt(true).includes('remaining 120000 milliseconds'),
      prompt(false).includes('Continue the same speech'),
    ],
    expected: [true, true, true, false],
  });
});
