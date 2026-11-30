import { virtualClock } from '@daisy/clock/testing';
import type { RoundCommandEnvelope } from '@daisy/protocol/round-command';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { scope } from './bot-scope.test-support';
import type { FloorView } from './model/floor-view';
import { offerInstants } from './model/offer-instants';
import { offerWindow, type PointRules } from './model/point-part';
import type { PointLine } from './model/point-line';
import type { BotSpeechJob } from './publication';
import { createSeatPoints } from './seat-points';

setupRitewayBun();

const policy = {
  maxDurationMs: 15_000,
  protectedStartMs: 60_000,
  protectedEndMs: 60_000,
  requestLapseMs: 10_000,
};
const owner: PointRules = {
  roundId: 'round',
  sequence: 2,
  self: 'bot',
  role: 'owner',
  allies: [],
  seatOrder: ['bot', 'a'],
  policy,
  speechMs: 360_000,
  ownLinesEndedAtMs: [],
};
const opponent: PointRules = {
  ...owner,
  role: 'opponent',
  seatOrder: ['speaker', 'bot'],
};
const base: Omit<FloorView, 'nowMs'> = {
  version: 5,
  segment: { durationMs: 360_000, dueAtMs: 360_000 },
  interjection: { phase: 'none' },
  cooldowns: [],
  commands: [],
  points: [],
};
const job = (text: string): BotSpeechJob => ({
  scope,
  token: 't',
  phraseId: 'voiced',
  text,
  pcm: new Int16Array(240),
  sampleRate: 24000,
  channels: 1,
});

/**
 * One seat over a stub store: the stored Round is `stored`, read on the
 * seat's cadence with the database clock equal to the virtual one, and each
 * press is recorded before `pressed` answers it.
 */
const seatOver = (input: {
  readonly rules: PointRules;
  readonly clock: ReturnType<typeof virtualClock>;
  readonly store: { stored: Omit<FloorView, 'nowMs'> };
  readonly pressed: (envelope: RoundCommandEnvelope) => Promise<unknown>;
  readonly prepareLine?: (line: PointLine) => Promise<BotSpeechJob | null>;
  readonly thanks?: () => Promise<BotSpeechJob>;
}) => {
  let ids = 0;
  const presses: RoundCommandEnvelope[] = [];
  const seat = createSeatPoints({
    rules: input.rules,
    readFloor: async () => ({
      ...input.store.stored,
      nowMs: input.clock.nowMs(),
    }),
    press: (envelope) => {
      presses.push(envelope);
      return input.pressed(envelope);
    },
    prepareLine: async (line) =>
      input.prepareLine ? input.prepareLine(line) : job(line.kind),
    thanks: async () => (input.thanks ? input.thanks() : job('Thank you.')),
    ask: async () => undefined,
    audible: () => false,
    maxDurationMs: policy.maxDurationMs,
    nextId: () => `id${++ids}`.padEnd(24, 'x'),
    waits: input.clock,
    pollMs: 250,
    failed: () => undefined,
  });
  seat.start();
  return { seat, presses };
};
const lost = () => Promise.reject(new Error('socket closed'));
const offered = (requestedAtMs: number): FloorView['interjection'] => ({
  phase: 'requested',
  requests: [{ participantId: 'a', requestedAtMs }],
});

describe('a bot speaker’s presses through its seat (BOTI-1, DEC-538)', () => {
  test('a grant that committed before its answer was lost', async () => {
    const clock = virtualClock(128_000);
    const store = { stored: { ...base, interjection: offered(119_000) } };
    const { seat, presses } = seatOver({
      rules: owner,
      clock,
      store,
      // The Round takes the grant; the answer never arrives.
      pressed: () => {
        store.stored = {
          ...base,
          version: 6,
          interjection: {
            phase: 'speaking',
            holderParticipantId: 'a',
            grantedAtMs: 128_000,
            point: true,
          },
        };
        return lost();
      },
    });
    await clock.advance(2_000);
    await seat.stop();
    assert({
      given:
        'an offer due an answer, a grant submitted, and its answer lost after it committed',
      should: 'read the stored Round again and never press a second time',
      actual: presses.map((envelope) => envelope.command.type),
      expected: ['grant_floor'],
    });
  });

  test('a grant submitted but never committed', async () => {
    const clock = virtualClock(128_000);
    const store = { stored: { ...base, interjection: offered(119_000) } };
    let answered = 0;
    const { seat, presses } = seatOver({
      rules: owner,
      clock,
      store,
      pressed: () => {
        answered += 1;
        if (answered === 1) return lost();
        store.stored = {
          ...base,
          version: 6,
          interjection: {
            phase: 'speaking',
            holderParticipantId: 'a',
            grantedAtMs: 128_300,
            point: true,
          },
        };
        return Promise.resolve();
      },
    });
    await clock.advance(2_000);
    await seat.stop();
    assert({
      given: 'a grant whose answer was lost and that the Round never took',
      should:
        'decide afresh from the stored Round and press once more, with a fresh id',
      actual: {
        types: presses.map((envelope) => envelope.command.type),
        fresh: new Set(presses.map((envelope) => envelope.commandId)).size,
      },
      expected: { types: ['grant_floor', 'grant_floor'], fresh: 2 },
    });
  });
});

describe('a bot speaker’s hold and reply (BOTI-3)', () => {
  const granted = (grantedAtMs: number): Omit<FloorView, 'nowMs'> => ({
    ...base,
    version: 6,
    interjection: {
      phase: 'speaking',
      holderParticipantId: 'a',
      grantedAtMs,
      point: true,
    },
  });
  const ended = (from: number, to: number): Omit<FloorView, 'nowMs'> => ({
    ...base,
    version: 7,
    points: [{ participantId: 'a', startedAtMs: from, endedAtMs: to }],
  });

  test('the reply in hand when the point ends', async () => {
    const clock = virtualClock(130_000);
    const store = { stored: granted(130_000) };
    const { seat } = seatOver({
      rules: owner,
      clock,
      store,
      pressed: () => Promise.resolve(),
      prepareLine: async () => job('Your example proves our point.'),
    });
    await clock.advance(250);
    const boundary = seat.boundary(new AbortController().signal);
    const heard: { said: BotSpeechJob | null | 'held' } = { said: 'held' };
    void boundary.then((reply) => {
      heard.said = reply;
    });
    await clock.advance(5_000);
    const whileHeld = heard.said;
    store.stored = ended(130_000, 145_000);
    await clock.advance(500);
    await seat.stop();
    assert({
      given:
        'the speech at a sentence boundary while a point holds the floor, then the point ending',
      should:
        'stay held, then hand back the prepared reply under a fresh line id',
      actual: {
        whileHeld,
        text: heard.said === 'held' ? undefined : heard.said?.text,
        fresh: heard.said !== 'held' && heard.said?.phraseId !== 'voiced',
      },
      expected: {
        whileHeld: 'held',
        text: 'Your example proves our point.',
        fresh: true,
      },
    });
  });

  test('a reply not ready in time', async () => {
    const clock = virtualClock(130_000);
    const store = { stored: granted(130_000) };
    const { seat } = seatOver({
      rules: owner,
      clock,
      store,
      pressed: () => Promise.resolve(),
      prepareLine: () => new Promise(() => undefined),
    });
    await clock.advance(250);
    store.stored = ended(130_000, 131_000);
    await clock.advance(250);
    const endedAt = clock.nowMs();
    const reply = await clock.run(seat.boundary(new AbortController().signal));
    await seat.stop();
    assert({
      given: 'a point that ended with its reply still being prepared',
      should: 'say "Thank you." 1.5 s after it ended, then resume',
      actual: { text: reply?.text, waitedMs: clock.nowMs() - endedAt },
      expected: { text: 'Thank you.', waitedMs: 1_500 },
    });
  });
});

describe('a bot speaker’s stand-in and its waits (BOTI-3)', () => {
  const granted = (grantedAtMs: number): Omit<FloorView, 'nowMs'> => ({
    ...base,
    version: 6,
    interjection: {
      phase: 'speaking',
      holderParticipantId: 'a',
      grantedAtMs,
      point: true,
    },
  });
  const ended = (version: number): Omit<FloorView, 'nowMs'> => ({
    ...base,
    version,
  });

  test('"Thank you." still being voiced when it is due', async () => {
    const clock = virtualClock(130_000);
    const store = { stored: granted(130_000) };
    let voicings = 0;
    const { seat } = seatOver({
      rules: owner,
      clock,
      store,
      pressed: () => Promise.resolve(),
      prepareLine: () => new Promise(() => undefined),
      thanks: async () => {
        voicings += 1;
        await clock.sleep(3_000);
        return job(`Thank you. #${voicings}`);
      },
    });
    await clock.advance(250);
    store.stored = ended(7);
    await clock.advance(250);
    const first = await clock.run(seat.boundary(new AbortController().signal));
    // A second point, granted and ended before its stand-in is voiced.
    store.stored = granted(140_000);
    await clock.advance(250);
    store.stored = ended(9);
    await clock.advance(250);
    const second = await clock.run(seat.boundary(new AbortController().signal));
    await seat.stop();
    assert({
      given:
        'a reply never ready and its "Thank you." voiced 3 s after the grant, then a second point',
      should:
        'wait for that point’s own stand-in and say it, never nothing and never the last point’s',
      actual: [first?.text, second?.text],
      expected: ['Thank you. #1', 'Thank you. #2'],
    });
  });

  test('a held speech leaves no listener behind', async () => {
    const clock = virtualClock(130_000);
    const store = { stored: granted(130_000) };
    const { seat } = seatOver({
      rules: owner,
      clock,
      store,
      pressed: () => Promise.resolve(),
      prepareLine: async () => job('It is.'),
    });
    const turn = new AbortController();
    let listening = 0;
    const add = turn.signal.addEventListener.bind(turn.signal);
    const remove = turn.signal.removeEventListener.bind(turn.signal);
    turn.signal.addEventListener = ((...args: Parameters<typeof add>) => {
      listening += 1;
      add(...args);
    }) as typeof add;
    turn.signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
      listening -= 1;
      remove(...args);
    }) as typeof remove;
    await clock.advance(250);
    const held = seat.boundary(turn.signal);
    // Many reads change the part while the speech is held.
    for (let read = 0; read < 20; read += 1) {
      store.stored = { ...granted(130_000), version: 6 + read };
      await clock.advance(250);
    }
    store.stored = ended(40);
    await clock.advance(250);
    await clock.run(held);
    await seat.stop();
    assert({
      given:
        'a speech held at its boundary through twenty reads, then released',
      should: 'leave no listener on the turn’s signal',
      actual: listening,
      expected: 0,
    });
  });
});

describe('a bot opponent’s offer across a restart (BOTI-4, BOTI-5, DEC-538)', () => {
  const [first] = offerInstants(
    { roundId: 'round', sequence: 2, participantId: 'bot' },
    offerWindow({ ...base, nowMs: 0 }, policy),
  );

  test('an offer stored before its answer was lost, then a restart', async () => {
    const clock = virtualClock(first - 10_000);
    const store = { stored: base };
    const before = seatOver({
      rules: opponent,
      clock,
      store,
      pressed: () => {
        store.stored = {
          ...base,
          version: 6,
          interjection: {
            phase: 'requested',
            requests: [{ participantId: 'bot', requestedAtMs: first }],
          },
          commands: [{ type: 'request_floor', atMs: first }],
        };
        return lost();
      },
    });
    await clock.advance(10_100);
    // The worker is lost between submit and answer; another claims the seat.
    await before.seat.stop();
    const after = seatOver({
      rules: opponent,
      clock,
      store,
      pressed: () => Promise.resolve(),
    });
    await clock.advance(1_500);
    await after.seat.stop();
    assert({
      given:
        'an offer at the seat’s instant that the Round stored, its answer lost, and the seat restarted',
      should: 'never offer at that instant again',
      actual: [before.presses.length, after.presses.length],
      expected: [1, 0],
    });
  });

  test('an offer submitted but never stored, then a restart', async () => {
    const clock = virtualClock(first - 10_000);
    const store = { stored: base };
    const before = seatOver({
      rules: opponent,
      clock,
      store,
      pressed: lost,
    });
    await clock.advance(10_000);
    await clock.settle();
    await before.seat.stop();
    const after = seatOver({
      rules: opponent,
      clock,
      store,
      pressed: () => Promise.resolve(),
    });
    await clock.advance(400);
    await after.seat.stop();
    assert({
      given:
        'an offer the Round never stored, the seat restarted inside the instant’s grace',
      should: 'decide afresh from the stored Round and offer once',
      actual: [before.presses.length, after.presses.length],
      expected: [1, 1],
    });
  });
});
