import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createTurnTaking, turnTakingSettings } from './turn-taking';

setupRitewayBun();

type Machine = ReturnType<typeof createTurnTaking>;
/** Feeds one 10 ms frame per step from `from` to `to` and collects the events. */
const run = (
  machine: Machine,
  from: number,
  to: number,
  level: (at: number) => number | null,
  aiPlaying = false,
) => {
  const events: string[] = [];
  for (let at = from; at < to; at += 10) {
    const event = machine.feed({ at, level: level(at), aiPlaying });
    if (event)
      events.push(
        event.kind === 'end-of-turn'
          ? `end-of-turn@${at} spoke-until ${event.spokeUntil}`
          : `${event.kind}@${at}`,
      );
  }
  return events;
};
const steady = (level: number) => () => level;
/** Speech as a microphone hears it: 120 ms syllables, each with a 50 ms dip to near silence. */
const syllables = (peak: number) => (at: number) =>
  at % 120 < 70 ? peak : 0.004;

describe('createTurnTaking', () => {
  test('a peer speaks, pauses and their turn ends', () => {
    const machine = createTurnTaking(turnTakingSettings);
    assert({
      given: 'silence',
      should: 'report nothing',
      actual: run(machine, 0, 500, steady(0.002)),
      expected: [],
    });
    assert({
      given: 'speech with syllable dips',
      should:
        'report speech starting once, after the minimum speech time, and going on once it passes an interjection’s length',
      actual: run(machine, 500, 2000, (at) => syllables(0.08)(at - 500)),
      expected: ['speech-start@650', 'sustained@1220'],
    });
    assert({
      given: 'a 400 ms breath, then more speech',
      should: 'not end the turn',
      actual: [
        ...run(machine, 2000, 2400, steady(0.002)),
        ...run(machine, 2400, 3000, (at) => syllables(0.08)(at - 2400)),
      ],
      expected: [],
    });
    assert({
      given: 'silence longer than the end-of-turn pause',
      should:
        'report the end of the turn once, naming the instant the peer last spoke',
      actual: run(machine, 3000, 4500, steady(0.002)),
      expected: ['end-of-turn@3930 spoke-until 2940'],
    });
  });

  test('talking over the bot is a barge-in within 300 ms', () => {
    const machine = createTurnTaking(turnTakingSettings);
    assert({
      given: "a trace of the bot's own voice in the microphone",
      should: 'not count as a barge-in',
      actual: run(machine, 0, 1000, steady(0.02), true),
      expected: [],
    });
    assert({
      given: 'speech with syllable dips while the bot plays',
      should: 'report one barge-in within 300 ms',
      actual: run(machine, 1000, 1600, (at) => syllables(0.1)(at - 1000), true),
      expected: ['barge-in@1200'],
    });
    assert({
      given: 'the peer mid-turn after a barge-in',
      should: 'be speaking, then end the turn after a pause',
      actual: [
        machine.speaking(),
        run(machine, 1600, 3000, steady(0.002)).length,
        machine.speaking(),
      ],
      expected: [true, 1, false],
    });
  });

  test('a single loud frame is not a barge-in', () => {
    const machine = createTurnTaking(turnTakingSettings);
    assert({
      given: 'one click while the bot plays',
      should: 'report nothing',
      actual: run(machine, 0, 600, (at) => (at === 100 ? 0.5 : 0.002), true),
      expected: [],
    });
  });

  test('unheard audio keeps a turn and never starts one', () => {
    const idle = createTurnTaking(turnTakingSettings);
    assert({
      given: 'no fresh audio and no turn in progress',
      should: 'report nothing, however long',
      actual: run(idle, 0, 3000, steady(null as never)),
      expected: [],
    });
    const machine = createTurnTaking(turnTakingSettings);
    run(machine, 0, 1000, syllables(0.08));
    assert({
      given: 'a 300 ms gap in the audio mid-turn, then speech again',
      should: 'keep the turn in progress and report no second start',
      actual: [
        ...run(machine, 1000, 1300, () => null),
        ...run(machine, 1300, 1800, (at) => syllables(0.08)(at - 1300)),
        String(machine.speaking()),
      ],
      expected: ['true'],
    });
    assert({
      given: 'a peer unheard for the end-of-turn pause, mid-turn',
      should: 'end the turn',
      actual: run(machine, 1800, 3000, () => null).map(
        (event) => event.split('@')[0],
      ),
      expected: ['end-of-turn'],
    });
  });
});

test('speech that goes on past the brief bound is reported sustained, once a turn', () => {
  const machine = createTurnTaking(turnTakingSettings);
  assert({
    given:
      'two seconds of speech with syllable dips, then quiet, then speech again',
    should:
      'report the start, then that it has gone on once 700 ms of it was heard, the end, and the same for the next turn',
    actual: [
      ...run(machine, 0, 2000, syllables(0.08)),
      ...run(machine, 2000, 3500, steady(0.002)),
      ...run(machine, 3500, 4500, (at) => syllables(0.08)(at - 3500)),
    ],
    expected: [
      'speech-start@150',
      'sustained@720',
      'end-of-turn@2970 spoke-until 1980',
      'speech-start@3650',
      'sustained@4220',
    ],
  });
  const over = createTurnTaking(turnTakingSettings);
  assert({
    given: 'a second of speech over the bot',
    should: 'report the barge-in, then that it has gone on',
    actual: run(over, 0, 1000, syllables(0.1), true),
    expected: ['barge-in@200', 'sustained@720'],
  });
});

describe('a brief sound', () => {
  /** `ms` of steady sound from `from`, then quiet. */
  const burst = (from: number, ms: number) => (at: number) =>
    at >= from && at < from + ms ? 0.08 : 0.002;
  test('ends its turn after the shorter pause', () => {
    assert({
      given: '300 ms of sound, a cough or one word, then quiet',
      should:
        'end the turn 500 ms into the quiet, not 900, naming when the sound stopped',
      actual: run(
        createTurnTaking(turnTakingSettings),
        0,
        3000,
        burst(1000, 300),
      ),
      expected: ['speech-start@1150', 'end-of-turn@1880 spoke-until 1290'],
    });
    assert({
      given: '700 ms of speech, then quiet',
      should: 'be a turn like any other and wait out the full pause',
      actual: run(
        createTurnTaking(turnTakingSettings),
        0,
        3000,
        burst(1000, 700),
      ),
      expected: [
        'speech-start@1150',
        'sustained@1690',
        'end-of-turn@2680 spoke-until 1690',
      ],
    });
  });
  test('over the bot is a barge-in that ends as soon', () => {
    assert({
      given:
        '300 ms of sound over the bot, whose own voice may still come back for 400 ms after it stops',
      should:
        'report the barge-in, then the end of that brief turn 500 ms into the quiet',
      actual: (() => {
        const machine = createTurnTaking(turnTakingSettings);
        return [
          ...run(machine, 0, 1600, burst(1000, 300), true),
          ...run(machine, 1600, 3000, burst(1000, 300)),
        ];
      })(),
      expected: ['barge-in@1200', 'end-of-turn@1880 spoke-until 1290'],
    });
  });
  test('followed by more speech before the shorter pause is one turn', () => {
    assert({
      given: 'a first word, a 400 ms breath, then a full question',
      should: 'keep one turn and end it after the full pause',
      actual: run(createTurnTaking(turnTakingSettings), 0, 5000, (at) =>
        burst(1000, 300)(at) > 0.01 ? 0.08 : burst(1700, 1500)(at),
      ),
      expected: [
        'speech-start@1150',
        'sustained@1700',
        'end-of-turn@4180 spoke-until 3190',
      ],
    });
  });
});

test('sound under the barge-in level while the bot plays does not move when the peer last spoke', () => {
  const machine = createTurnTaking(turnTakingSettings);
  run(machine, 0, 1000, steady(0.08));
  // The bot starts over the peer's pause: its echo sits between the levels.
  run(machine, 1000, 2000, steady(0.02), true);
  assert({
    given:
      'a peer who stopped at 990 ms, then a second of faint echo while the bot plays, then silence',
    should: 'end the turn naming 990 ms, not the echo',
    actual: run(machine, 2000, 3200, steady(0.002)).map(
      (event) => event.split(' spoke-until ')[1],
    ),
    expected: ['990'],
  });
});

test('two clicks either side of lost frames are neither speech nor a barge-in', () => {
  const clicks = (aiPlaying: boolean) => {
    const machine = createTurnTaking(turnTakingSettings);
    return [0, 400].map((at) => machine.feed({ at, level: 0.5, aiPlaying }));
  };
  assert({
    given:
      'one loud frame, 400 ms with no frame at all, then another loud frame',
    should: 'report nothing, listening or while the bot plays',
    actual: [clicks(false), clicks(true)],
    expected: [
      [null, null],
      [null, null],
    ],
  });
});
