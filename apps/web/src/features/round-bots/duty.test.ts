import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  initialSpeakerState,
  nextSpeakerState,
  retryPauseMs,
  type DutyEvent,
  type DutyRules,
  type SpeakerState,
} from './duty';

setupRitewayBun();

/** The speech's own speaker (INTX-17). */
const speech: DutyRules = { crossEx: false, asks: true, maxAttempts: 2 };
const asker: DutyRules = { crossEx: true, asks: true, maxAttempts: 2 };
const respondent: DutyRules = { crossEx: true, asks: false, maxAttempts: 2 };
/** Applies events in order and returns the last state with every effect raised. */
const after = (rules: DutyRules, ...events: DutyEvent[]) => {
  let state: SpeakerState = initialSpeakerState(rules);
  const effects: string[] = [];
  for (const event of events) {
    const step = nextSpeakerState(state, event, rules);
    state = step.state;
    effects.push(...step.effects);
  }
  return { duty: state.duty, midTurn: state.midTurn, effects };
};
const woke: DutyEvent = { type: 'woke' };
const turnEnded = (spokeUntilMs: number, spokeForMs = 800): DutyEvent => ({
  type: 'peer-turn-ended',
  peer: 'p',
  spokeUntilMs,
  spokeForMs,
});
const spoke = (audible: boolean, bought = true): DutyEvent => ({
  type: 'peer-spoke',
  peer: 'p',
  audible,
  bought,
});
const failed: DutyEvent = { type: 'failed', unusable: false };
const resumed: DutyEvent = { type: 'pause-ended' };
const delivered: DutyEvent = { type: 'delivered' };
const silence: DutyEvent = { type: 'silence-elapsed' };
const passed: DutyEvent = { type: 'passed' };
const peerTurn = (
  spokeUntilMs: number,
  brief = false,
  onSilence: 'press' | 'move-on' | null = 'press',
) => ({
  kind: 'peer-turn' as const,
  peer: 'p',
  spokeUntilMs,
  brief,
  onSilence,
});
type Answered = Extract<SpeakerState['duty'], { status: 'owed' }>['to'];
const speaking = (to: Answered, more: object = {}) => ({
  status: 'speaking' as const,
  to,
  attempts: 0,
  setbacks: 0,
  talkOver: null,
  hushes: 0,
  said: false,
  ...more,
});
const owed = (to: Answered, more: object = {}) => ({
  status: 'owed' as const,
  to,
  attempts: 0,
  setbacks: 0,
  paused: false,
  ...more,
});
const waiting = (more: object = {}) => ({
  status: 'waiting' as const,
  onSilence: null,
  yielded: null,
  ...more,
});

test('a bot never opens a speech it does not hold (INTX-17)', () => {
  const partner: DutyRules = { crossEx: false, asks: false, maxAttempts: 2 };
  assert({
    given:
      'a bot seat in a speech another seat is scheduled to, woken and hearing a turn end',
    should: 'wait and owe nothing, so it never speaks over the speaker',
    actual: after(partner, woke, turnEnded(5_000), woke).duty.status,
    expected: 'waiting',
  });
});

describe('a speech', () => {
  test('is owed once and over when delivered', () => {
    assert({
      given: 'a speech claim woken, delivered and woken again',
      should: 'speak once and then owe nothing ever again',
      actual: after(speech, woke, { type: 'delivered' }, woke),
      expected: {
        duty: { status: 'over' },
        midTurn: [],
        effects: ['start', 'drop'],
      },
    });
  });
  test('keeps its answer through a refusal and spends no attempt', () => {
    assert({
      given: 'a refusal that can clear',
      should: 'stay owed with no attempt spent and wake again soon',
      actual: after(speech, woke, {
        type: 'deferred',
        authorityChanged: true,
      }),
      expected: {
        duty: {
          status: 'owed',
          to: { kind: 'opening' },
          attempts: 0,
          setbacks: 1,
          paused: true,
        },
        midTurn: [],
        effects: ['start', 'retry-soon'],
      },
    });
  });
  test('ends after its attempts are spent, and at a final refusal', () => {
    assert({
      given: 'two failed attempts',
      should: 'retry once, then be over',
      actual: after(speech, woke, failed, resumed, woke, failed).duty,
      expected: { status: 'over' },
    });
    assert({
      given: 'a refusal that cannot clear',
      should: 'be over',
      actual: after(speech, woke, { type: 'refused-for-good' }).duty,
      expected: { status: 'over' },
    });
  });
  test('ignores its peers', () => {
    assert({
      given: 'peer activity during a speech',
      should: 'change nothing',
      actual: after(speech, woke, spoke(true), turnEnded(5)),
      expected: {
        duty: speaking({ kind: 'opening' }),
        midTurn: [],
        effects: ['start'],
      },
    });
  });
});

describe('a pause after a setback', () => {
  const deferred: DutyEvent = { type: 'deferred', authorityChanged: false };
  const pauseOf = (...events: DutyEvent[]) =>
    retryPauseMs(after(speech, ...events).duty);
  test('holds its own turn back, for longer each time in a row', () => {
    assert({
      given: 'a paused turn woken by a pulse before its pause is over',
      should: 'start nothing',
      actual: after(speech, woke, deferred, woke).effects,
      expected: ['start', 'retry-soon'],
    });
    assert({
      given: 'one, two and six setbacks in a row, each after its pause ended',
      should: 'pause 200 ms, then 400 ms, and never more than 3 s',
      actual: [
        pauseOf(woke, deferred),
        pauseOf(woke, deferred, { type: 'pause-ended' }, woke, deferred),
        pauseOf(
          ...Array.from({ length: 6 }, () => [
            { type: 'pause-ended' } as const,
            woke,
            deferred,
          ]).flat(),
        ),
      ],
      expected: [200, 400, 3000],
    });
    assert({
      given: 'a setback, a phrase said, then another setback',
      should: 'start its pauses short again',
      actual: pauseOf(
        woke,
        deferred,
        { type: 'pause-ended' },
        woke,
        { type: 'phrase-said' },
        deferred,
      ),
      expected: 200,
    });
  });
  test('never holds back the turn that replaces it', () => {
    assert({
      given:
        'the asking seat’s opening paused by a refusal, then a peer turn ending, then a pulse',
      should:
        'start the answer to that peer at once, with nothing carried over',
      actual: after(asker, woke, deferred, turnEnded(7), woke),
      expected: {
        duty: speaking(peerTurn(7)),
        midTurn: [],
        effects: ['start', 'retry-soon', 'drop', 'start'],
      },
    });
  });
});

describe('a cross-examination', () => {
  test('the asking seat opens; the respondent waits for a question to end', () => {
    assert({
      given: 'each seat when the segment opens',
      should: 'owe the opening only from the asking seat',
      actual: [
        initialSpeakerState(asker).duty,
        initialSpeakerState(respondent).duty,
      ],
      expected: [owed({ kind: 'opening' }), waiting()],
    });
  });
  test('a peer who speaks while the bot is not audible throws nothing away', () => {
    assert({
      given: 'a peer starting to speak while the answer is being prepared',
      should: 'keep the turn and mark that peer mid-turn',
      actual: after(respondent, turnEnded(1), woke, spoke(false)),
      expected: {
        duty: speaking(peerTurn(1, false, null)),
        midTurn: ['p'],
        effects: ['drop', 'start'],
      },
    });
  });
  test('a peer who resumes before anything was bought stands the turn down', () => {
    assert({
      given:
        'a peer starting to speak again while the turn still waits for their line',
      should:
        'stop the turn with nothing bought and wait for their turn to end',
      actual: after(respondent, turnEnded(1), woke, spoke(false, false)),
      expected: {
        duty: waiting({
          yielded: { to: peerTurn(1, false, null), attempts: 0, setbacks: 0 },
        }),
        midTurn: ['p'],
        effects: ['drop', 'start', 'restart'],
      },
    });
  });
  test('a peer talking over the bot hushes it, and the turn keeps what it bought', () => {
    assert({
      given: 'a peer talking over the bot',
      should:
        'silence the phrase in play, stay on the same turn and mark that peer mid-turn',
      actual: after(asker, woke, spoke(true)),
      expected: {
        duty: speaking(
          { kind: 'opening' },
          { talkOver: { peer: 'p', hushed: true } },
        ),
        midTurn: ['p'],
        effects: ['start', 'hush'],
      },
    });
    assert({
      given: 'that sound proving an interjection: 500 ms, then quiet',
      should:
        'free the floor on the same turn, so the answer goes on, and count the hush',
      actual: after(asker, woke, spoke(true), turnEnded(9, 500)),
      expected: {
        duty: speaking({ kind: 'opening' }, { hushes: 1 }),
        midTurn: [],
        effects: ['start', 'hush'],
      },
    });
    assert({
      given: 'that peer going on for a turn of their own',
      should: 'stop the turn and owe an answer to what they said',
      actual: after(asker, woke, spoke(true), turnEnded(9, 900)),
      expected: {
        duty: owed(peerTurn(9)),
        midTurn: [],
        effects: ['start', 'hush', 'restart'],
      },
    });
    assert({
      given: 'another peer’s brief sound ending while the bot is hushed',
      should: 'leave the bot hushed for the peer who talked over it',
      actual: after(asker, woke, spoke(true), {
        type: 'peer-turn-ended',
        peer: 'q',
        spokeUntilMs: 3,
        spokeForMs: 350,
      }),
      expected: {
        duty: speaking(
          { kind: 'opening' },
          { talkOver: { peer: 'p', hushed: true } },
        ),
        midTurn: ['p'],
        effects: ['start', 'hush'],
      },
    });
  });
  test('two interjections in a row and the phrase in play is said through', () => {
    const twice = [
      woke,
      spoke(true),
      turnEnded(1, 300),
      spoke(true),
      turnEnded(2, 300),
    ] as const;
    assert({
      given:
        'two sounds over one phrase that both proved brief, then a third sound over it',
      should:
        'not hush a third time, yet keep that peer mid-turn so nothing new starts over them',
      actual: after(asker, ...twice, spoke(true)),
      expected: {
        duty: speaking(
          { kind: 'opening' },
          { hushes: 2, talkOver: { peer: 'p', hushed: false } },
        ),
        midTurn: ['p'],
        effects: ['start', 'hush', 'hush'],
      },
    });
    assert({
      given:
        'that third sound, said through, proving an interjection of 500 ms',
      should:
        'keep the answer it bought and count it, never buying another for it',
      actual: after(asker, ...twice, spoke(true), turnEnded(3, 500)),
      expected: {
        duty: speaking({ kind: 'opening' }, { hushes: 3 }),
        midTurn: [],
        effects: ['start', 'hush', 'hush'],
      },
    });
    assert({
      given: 'that third sound proving a turn of their own',
      should: 'still replace the answer once their turn ends',
      actual: after(asker, ...twice, spoke(true), turnEnded(3, 900)).duty,
      expected: owed(peerTurn(3)),
    });
    assert({
      given: 'that third sound going on past an interjection’s length',
      should: 'hush the phrase after all: speech that goes on takes the floor',
      actual: after(asker, ...twice, spoke(true), {
        type: 'peer-spoke-on',
        peer: 'p',
        audible: true,
      }),
      expected: {
        duty: speaking(
          { kind: 'opening' },
          { hushes: 2, talkOver: { peer: 'p', hushed: true } },
        ),
        midTurn: ['p'],
        effects: ['start', 'hush', 'hush', 'hush'],
      },
    });
    assert({
      given:
        'speech that goes on while the bot is already hushed, or is not audible',
      should: 'change nothing',
      actual: [
        after(asker, woke, spoke(true), {
          type: 'peer-spoke-on',
          peer: 'p',
          audible: false,
        }).effects,
        after(respondent, turnEnded(1), woke, spoke(false), {
          type: 'peer-spoke-on',
          peer: 'p',
          audible: false,
        }).effects,
      ],
      expected: [
        ['start', 'hush'],
        ['drop', 'start'],
      ],
    });
    assert({
      given: 'a phrase said after an interjection',
      should: 'start the count again, and mark the turn said',
      actual: after(asker, woke, spoke(true), turnEnded(1, 300), {
        type: 'phrase-said',
      }).duty,
      expected: speaking({ kind: 'opening' }, { said: true }),
    });
  });
  test('a newer peer turn replaces the one being answered', () => {
    assert({
      given: 'a peer turn ending while an earlier one is being answered',
      should: 'restart for the newer turn',
      actual: after(respondent, turnEnded(1), woke, turnEnded(2)),
      expected: {
        duty: owed(peerTurn(2, false, null)),
        midTurn: [],
        effects: ['drop', 'start', 'restart'],
      },
    });
  });
  test('a turn that was spoken earlier but ends later replaces nothing', () => {
    const late: DutyEvent = {
      type: 'peer-turn-ended',
      peer: 'q',
      spokeUntilMs: 1,
      spokeForMs: 800,
    };
    assert({
      given:
        'one peer’s turn ended and one attempt spent, then another peer’s earlier turn ending late',
      should: 'keep owing the turn spoken last, with its attempt still counted',
      actual: after(respondent, turnEnded(5), woke, failed, late),
      expected: {
        duty: owed(peerTurn(5, false, null), {
          attempts: 1,
          setbacks: 1,
          paused: true,
        }),
        midTurn: [],
        effects: ['drop', 'start', 'retry-soon'],
      },
    });
  });
  test('a brief sound is owed an answer only once its words are heard', () => {
    assert({
      given:
        'the asking seat’s question, then 350 ms of peer sound that starts and ends',
      should: 'owe that brief turn, which may be a one-word reply',
      actual: after(asker, woke, delivered, spoke(false), turnEnded(5, 350)),
      expected: {
        duty: owed(peerTurn(5, true)),
        midTurn: [],
        effects: ['start', 'drop', 'await-reply', 'drop'],
      },
    });
    assert({
      given: 'that brief turn started, and no words for it in the transcript',
      should:
        'owe nothing for it, and count the asking seat’s question as still unanswered',
      actual: after(
        asker,
        woke,
        delivered,
        spoke(false),
        turnEnded(5, 350),
        woke,
        passed,
      ),
      expected: {
        duty: waiting({ onSilence: 'press' }),
        midTurn: [],
        effects: [
          'start',
          'drop',
          'await-reply',
          'drop',
          'start',
          'drop',
          'await-reply',
        ],
      },
    });
    assert({
      given: 'a respondent hearing a sound with no words',
      should: 'go back to waiting, and press nothing',
      actual: after(respondent, turnEnded(5, 350), woke, passed),
      expected: {
        duty: waiting(),
        midTurn: [],
        effects: ['drop', 'start', 'drop'],
      },
    });
    assert({
      given: 'that sound’s end reported again',
      should: 'not be waited for a second time',
      actual: after(
        respondent,
        turnEnded(5, 350),
        woke,
        passed,
        turnEnded(5, 350),
      ).duty,
      expected: waiting(),
    });
    assert({
      given: 'a brief sound while an answer to an earlier turn is prepared',
      should: 'leave that answer alone',
      actual: after(respondent, turnEnded(1), woke, turnEnded(2, 350)).effects,
      expected: ['drop', 'start'],
    });
    assert({
      given: 'a full turn whose words asked nothing of the respondent',
      should: 'be passed too, and not waited for again',
      actual: [
        after(respondent, turnEnded(1), woke, passed).duty,
        after(respondent, turnEnded(1), woke, passed, turnEnded(1)).duty,
      ],
      expected: [waiting(), waiting()],
    });
    assert({
      given: 'the asking seat’s own opening',
      should: 'never be passed: it is always said',
      actual: after(asker, woke, passed).duty,
      expected: speaking({ kind: 'opening' }),
    });
  });
  test('a brief sound after a real question never loses its answer', () => {
    const stoodDown = (rules: DutyRules, ...opening: DutyEvent[]) =>
      after(
        rules,
        ...opening,
        turnEnded(4),
        woke,
        // A cough while the turn still waits for the question's line.
        spoke(false, false),
        turnEnded(5, 350),
      ).duty;
    // A respondent has no question of its own to press.
    const owedAgain = owed(peerTurn(4, false, null));
    assert({
      given:
        'a real question, the answer started but nothing bought, then a 350 ms sound from the peer, for the respondent and for the asking seat',
      should: 'owe the answer to the real question again',
      actual: [stoodDown(respondent), stoodDown(asker, woke, delivered)],
      expected: [owedAgain, owed(peerTurn(4))],
    });
    assert({
      given:
        'a turn that had already spent an attempt, stood down for a sound that proves brief',
      should: 'be owed again with that attempt still counted',
      actual: after(
        respondent,
        turnEnded(4),
        woke,
        { type: 'failed', unusable: true },
        resumed,
        woke,
        spoke(false, false),
        turnEnded(5, 350),
      ).duty,
      expected: { ...owedAgain, attempts: 1, setbacks: 1 },
    });
    assert({
      given: 'the same, but the peer goes on for 450 ms',
      should: 'owe an answer to what they went on to say',
      actual: after(
        respondent,
        turnEnded(4),
        woke,
        spoke(false, false),
        turnEnded(5, 450),
      ).duty,
      expected: owed(peerTurn(5, false, null)),
    });
  });
  test('nothing starts, or is bought, while a peer is mid-turn', () => {
    const held = after(respondent, turnEnded(1), spoke(false), woke);
    assert({
      given:
        'a peer who speaks again after their turn ended and before the next wake',
      should: 'keep the answer owed and start nothing',
      actual: [held.duty.status, held.effects],
      expected: ['owed', ['drop']],
    });
    assert({
      given: 'that peer’s further speech proving brief, then a wake',
      should: 'start the answer to the turn that was owed',
      actual: after(
        respondent,
        turnEnded(1),
        spoke(false),
        woke,
        turnEnded(2, 350),
        woke,
      ).duty,
      expected: speaking(peerTurn(1, false, null)),
    });
  });
  test('attempts are counted per owed turn', () => {
    const spent = after(
      respondent,
      turnEnded(1),
      woke,
      failed,
      resumed,
      woke,
      failed,
    );
    assert({
      given: 'two failed attempts at one peer turn',
      should: 'give that turn up and wait',
      actual: spent.duty,
      expected: waiting(),
    });
    assert({
      given: 'a later peer turn after a spent one',
      should: 'be owed with no attempt spent',
      actual: after(
        respondent,
        turnEnded(1),
        woke,
        failed,
        resumed,
        woke,
        failed,
        turnEnded(2),
      ).duty,
      expected: owed(peerTurn(2, false, null)),
    });
  });
  test('changed authority drops a cross-examination answer but keeps the turn owed', () => {
    assert({
      given: 'a conflict while answering',
      should: 'stay owed, drop what was prepared and wake again soon',
      actual: after(respondent, turnEnded(1), woke, {
        type: 'deferred',
        authorityChanged: true,
      }).effects.slice(2),
      expected: ['drop', 'retry-soon'],
    });
  });
  test('the asking seat presses a question that met silence, moves on once, then waits', () => {
    assert({
      given: 'the asking seat’s question delivered',
      should: 'wait for a reply and start counting the silence',
      actual: after(asker, woke, delivered),
      expected: {
        duty: waiting({ onSilence: 'press' }),
        midTurn: [],
        effects: ['start', 'drop', 'await-reply'],
      },
    });
    assert({
      given: 'silence after the question',
      should: 'owe the question pressed',
      actual: after(asker, woke, delivered, silence).duty,
      expected: owed({ kind: 'unanswered', again: false }),
    });
    const pressed = [woke, delivered, silence, woke, delivered] as const;
    assert({
      given: 'the pressed question delivered',
      should: 'count the silence again, this time to move on',
      actual: after(asker, ...pressed),
      expected: {
        duty: waiting({ onSilence: 'move-on' }),
        midTurn: [],
        effects: [
          'start',
          'drop',
          'await-reply',
          'start',
          'drop',
          'await-reply',
        ],
      },
    });
    assert({
      given: 'silence after the pressed question too',
      should: 'owe a different question',
      actual: after(asker, ...pressed, silence).duty,
      expected: owed({ kind: 'unanswered', again: true }),
    });
    assert({
      given: 'that different question delivered, then silence once more',
      should: 'only wait: nobody is there to ask',
      actual: after(asker, ...pressed, silence, woke, delivered, silence).duty,
      expected: waiting(),
    });
    assert({
      given: 'a peer who starts to reply before the silence elapses',
      should:
        'not press the question while they are mid-turn, and keep its presses for what their turn proves',
      actual: after(asker, woke, delivered, spoke(false), silence),
      expected: {
        duty: waiting({ onSilence: 'press' }),
        midTurn: ['p'],
        effects: ['start', 'drop', 'await-reply'],
      },
    });
    // A wordless sound: a brief peer turn whose words never come, passed.
    const cough = (at: number) =>
      [spoke(false), turnEnded(at, 250), woke, passed] as const;
    assert({
      given:
        'a wordless sound after the question, then after the pressed one, then after the different one',
      should:
        'leave each with the presses it had: press, then move on, then nothing',
      actual: [
        after(asker, woke, delivered, ...cough(5)).duty,
        after(asker, ...pressed, ...cough(5)).duty,
        after(asker, ...pressed, silence, woke, delivered, ...cough(5)).duty,
      ],
      expected: [
        waiting({ onSilence: 'press' }),
        waiting({ onSilence: 'move-on' }),
        waiting(),
      ],
    });
    // The move-on owed after the press met silence, not yet said.
    const moveOnOwed = [...pressed, silence] as const;
    assert({
      given:
        'the move-on owed, then a 600 ms reply that is passed, before it starts or while it is bought (stood down), then silence',
      should:
        'owe the move-on still: a turn never said leaves the question as it found it',
      actual: [
        after(
          asker,
          ...moveOnOwed,
          spoke(false),
          turnEnded(5, 600),
          woke,
          passed,
          silence,
        ).duty,
        after(
          asker,
          ...moveOnOwed,
          woke,
          spoke(false, false),
          turnEnded(5, 600),
          woke,
          passed,
          silence,
        ).duty,
      ],
      expected: [
        owed({ kind: 'unanswered', again: true }),
        owed({ kind: 'unanswered', again: true }),
      ],
    });
    assert({
      given:
        'the move-on bought and not yet voiced when a 600 ms reply ends and restarts it, the reply passed, then silence',
      should: 'owe the move-on still: bought is not said',
      actual: after(
        asker,
        ...moveOnOwed,
        woke,
        spoke(false, true),
        turnEnded(5, 600),
        woke,
        passed,
        silence,
      ).duty,
      expected: owed({ kind: 'unanswered', again: true }),
    });
    assert({
      given:
        'the move-on said, phrase and all, then a 600 ms reply that is passed, then silence',
      should: 'only wait: the move-on was spent',
      actual: after(
        asker,
        ...moveOnOwed,
        woke,
        { type: 'phrase-said' },
        spoke(false, true),
        turnEnded(5, 600),
        woke,
        passed,
        silence,
      ).duty,
      expected: waiting(),
    });
    assert({
      given:
        'a seat that has pressed and moved on, then a wordless sound and silence',
      should: 'press nothing: the passed sound buys no further question',
      actual: after(
        asker,
        ...pressed,
        silence,
        woke,
        delivered,
        ...cough(5),
        silence,
      ).duty,
      expected: waiting(),
    });
    assert({
      given: 'the respondent’s answer delivered, then silence',
      should: 'never press',
      actual: after(respondent, turnEnded(1), woke, delivered, silence).duty,
      expected: waiting(),
    });
  });
  test('a turn already replaced has no say over what replaced it', () => {
    assert({
      given:
        'a late failure from a turn that a peer’s own turn already replaced',
      should: 'leave the duty owing that peer',
      actual: after(asker, woke, spoke(true), turnEnded(9, 900), failed).duty,
      expected: owed(peerTurn(9)),
    });
  });
  test('a stopped claim is over', () => {
    assert({
      given: 'a stop while speaking',
      should: 'stop the turn and be over',
      actual: after(asker, woke, { type: 'stopped' }),
      expected: {
        duty: { status: 'over' },
        midTurn: [],
        effects: ['start', 'restart', 'drop'],
      },
    });
  });
});
