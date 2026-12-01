import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { emptyRuntimeCheckpointFor } from '@daisy/protocol/round';
import { twoSides } from '@daisy/protocol/seats';
import { type RoundView } from '@daisy/protocol/round-view';
import { postRoundCallPolicy } from '@daisy/protocol/post-round-call';
import { instantMs } from '@daisy/clock';
import {
  floorHoldersAt,
  isCallDebater,
  isLiveDebater,
  liveRoundOf,
  postRoundCallRoundOf,
} from './live-round';
import {
  aff,
  at,
  countdown,
  judge,
  neg,
  origin,
  ran,
  rules,
  startOf,
  unjudgedClosed,
  view,
  asAbandoned,
  asCompleted,
} from './live-round.test-support';

setupRitewayBun();

/** A speech's scheduled seat as `side:slot`; '' for a segment of several speakers. */
const sideSlotOf = (segment: (typeof rules)[number]) =>
  segment.speak.rights === 'one' && segment.speak.seat.kind === 'side'
    ? `${segment.speak.seat.side}:${segment.speak.seat.slot}`
    : '';

/** Each side's prep left, by side key. */
const prepOf = (room: ReturnType<typeof liveRoundOf>) =>
  room?.prep
    ? Object.fromEntries(room.prep.map((p) => [p.side, p.remainingMs]))
    : room?.prep;

describe('isLiveDebater', () => {
  test('who the round room is for', () => {
    assert({
      given: 'a debater, the judge, a stranger, and the debater once ended',
      should: 'admit only the debater of a round that has not ended',
      actual: [
        isLiveDebater(view, aff.actorId),
        isLiveDebater(view, judge.actorId),
        isLiveDebater(view, 'x'.repeat(24)),
        isLiveDebater(asCompleted(view), aff.actorId),
        isLiveDebater(asAbandoned(view), aff.actorId),
      ],
      expected: [true, false, false, false, false],
    });
  });
});

describe('liveRoundOf before the start', () => {
  const room = liveRoundOf(view, aff.actorId, origin);
  const first = rules[0]!;

  test('the debaters and the anonymous judge', () => {
    assert({
      given: 'a new round against a bot with a human judge',
      should:
        'seat you and the bot opposite, and list the judge without a name',
      actual: {
        self: room?.self,
        others: room?.others.map((other) => other.side),
        judge: room?.judge,
        ballots: room?.ballots,
        names: room?.people.map((p) => `${p.group}:${p.name}:${p.bot}`),
        leaked: JSON.stringify(room).includes('Riley'),
      },
      expected: {
        self: {
          id: aff.actorId,
          name: 'Sam Reyes',
          initials: 'SR',
          seat: { kind: 'side', side: 'affirmative', slot: 0 },
          side: 'affirmative',
          sideLabel: 'Affirmative',
          sideShort: 'Aff',
          tone: 'sky',
          rating: null,
        },
        others: ['negative'],
        judge: 'human',
        ballots: { judge: 'human', ai: null },
        names: [
          'affirmative:Sam Reyes:false',
          'negative:Practice bot:true',
          'judge:Judge:false',
        ],
        leaked: false,
      },
    });
  });

  test('a new round', () => {
    assert({
      given: 'a round whose clock has not started',
      should:
        'light no speech, show the first speech’s length and full prep, close the mic and record nothing',
      actual: {
        phase: room?.phase,
        liveIndex: room?.liveIndex,
        clock: room?.clock,
        prepMs: prepOf(room),
        micLive: room?.micLive,
      },
      expected: {
        phase: 'waiting',
        liveIndex: -1,
        clock: {
          kind: 'preview',
          label: `${first.key} · ${first.label}`,
          remainingMs: first.durationMs,
        },
        prepMs: { affirmative: 240_000, negative: 240_000 },
        micLive: false,
      },
    });
  });

  test('ranked and casual', () => {
    assert({
      given: 'the same round, ranked and then casual',
      should: 'offer the same assistant in both',
      actual: [
        liveRoundOf(
          { ...view, competitionType: 'ranked' },
          aff.actorId,
          origin,
        )?.agents.map((a) => a.title),
        room?.agents.map((a) => a.title),
      ],
      expected: [['Assistant'], ['Assistant']],
    });
  });

  test('outside the room', () => {
    assert({
      given: 'the judge, and a round with no opponent seated',
      should: 'give no room',
      actual: [
        liveRoundOf(view, judge.actorId, origin),
        liveRoundOf(
          { ...view, participants: [view.participants[0]!] },
          aff.actorId,
          origin,
        ),
      ],
      expected: [null, null],
    });
  });
});

describe('liveRoundOf during the round', () => {
  test('the countdown', () => {
    const room = liveRoundOf(ran(0), aff.actorId, origin + 4_000);
    assert({
      given: 'a started round 4 seconds into its countdown',
      should: 'wait, light the first speech and count down to it',
      actual: [room?.phase, room?.liveIndex, room?.clock],
      expected: [
        'waiting',
        0,
        {
          kind: 'countdown',
          label: 'Starts in',
          remainingMs: countdown - 4_000,
          note: 'Your microphone goes live just before your clock starts.',
        },
      ],
    });
  });

  test('who is told their microphone is about to open', () => {
    const NOTE = 'Your microphone goes live just before your clock starts.';
    const human = { ...neg, kind: 'human' as const };
    const partner = {
      ...aff,
      id: 'p4n6p8r2t4v6x8z1k3b5c7d9',
      actorId: 'q4n6p8r2t4v6x8z1k3b5c7d9',
      slot: 1,
    };
    const seated = (closed: number): RoundView => ({
      ...ran(closed, true),
      participants: [{ ...aff, label: 'Sam Reyes' }, human, partner],
    });
    const notes = (round: RoundView, sequence: number) =>
      [aff, human, partner].map(
        ({ actorId }) =>
          liveRoundOf(round, actorId, origin + startOf(sequence) + 1_000)?.clock
            ?.note === NOTE,
      );
    const types = rules.map(({ type }) => type);
    const crossEx = types.indexOf('cross_ex');
    const speech = types.indexOf('speech', crossEx);
    assert({
      given:
        'the gap before a speech, in a team with a partner in another slot',
      should: 'tell only the seat that speaks, never its partner',
      actual: notes(seated(speech), speech),
      expected: [
        sideSlotOf(rules[speech]!) === 'affirmative:0',
        sideSlotOf(rules[speech]!).startsWith('negative'),
        false,
      ],
    });
    assert({
      given: 'the gap before a cross-examination',
      should: 'tell every debater whose microphone opens, on both sides',
      actual: notes(seated(crossEx), crossEx).slice(0, 2),
      expected: [true, true],
    });
  });

  test('a seat in its own prep is told its microphone opens when prep ends', () => {
    const closed = rules.findIndex(
      (segment, index) =>
        index > 0 &&
        segment.type === 'speech' &&
        sideSlotOf(segment).startsWith('affirmative'),
    );
    const prepping: RoundView = {
      ...ran(closed, true),
      checkpoint: {
        ...emptyRuntimeCheckpointFor({ sides: twoSides }),
        prep: {
          phase: 'running',
          side: 'affirmative',
          started_at: at(startOf(closed)),
        },
      },
    };
    const clock = liveRoundOf(
      prepping,
      aff.actorId,
      origin + startOf(closed) + 1_000,
    )?.clock;
    assert({
      given: 'the next speaker in their own prep',
      should: 'say the microphone goes live when prep ends',
      actual: [clock?.label, clock?.note],
      expected: ['Your prep', 'Your microphone goes live when this prep ends.'],
    });
  });

  test('a seat that left never reads its microphone as live (INTX-12)', () => {
    const now = origin + startOf(1) + 10_000;
    const crossEx = ran(2);
    const leftBy = (participantId: string) => ({
      ...crossEx,
      checkpoint: {
        ...crossEx.checkpoint!,
        absent_participant_ids: [participantId],
      },
    });
    assert({
      given:
        'cross-examination, with every debater present, then with the negative gone, then with the affirmative gone',
      should:
        'grant the affirmative its microphone while it is present, whoever else left, and never once it left',
      actual: [
        liveRoundOf(crossEx, aff.actorId, now)?.micLive,
        liveRoundOf(leftBy(neg.id), aff.actorId, now)?.micLive,
        liveRoundOf(leftBy(aff.id), aff.actorId, now)?.micLive === true,
      ],
      expected: [true, true, false],
    });
  });

  test('a speech, from both sides', () => {
    const now = origin + startOf(0) + 60_000;
    const mine = liveRoundOf(ran(1), aff.actorId, now);
    const theirs = liveRoundOf(ran(1), neg.actorId, now);
    assert({
      given: 'the affirmative constructive a minute in',
      should:
        'give the affirmative its own speech with a live mic and the negative the opponent’s speech with a closed one',
      actual: [
        mine?.phase,
        mine?.micLive,
        mine?.liveIndex,
        mine?.clock,
        theirs?.phase,
        theirs?.micLive,
      ],
      expected: [
        'own-speech',
        true,
        0,
        {
          kind: 'speech',
          label: `${rules[0]!.key} · ${rules[0]!.label}`,
          remainingMs: rules[0]!.durationMs - 60_000,
        },
        'opponent-speaking',
        false,
      ],
    });
  });

  test('cross-examination', () => {
    const now = origin + startOf(1) + 30_000;
    assert({
      given: 'the negative’s cross-examination half a minute in',
      should: 'put both in cross-ex, the affirmative answering',
      actual: [
        liveRoundOf(ran(2), aff.actorId, now)?.phase,
        liveRoundOf(ran(2), aff.actorId, now)?.clock?.label,
        liveRoundOf(ran(2), neg.actorId, now)?.clock?.label,
      ],
      expected: [
        'cross-ex',
        'Cross-examination · You answer',
        'Cross-examination · You ask',
      ],
    });
  });

  test('pre-round prep', () => {
    const endsAt = at(1_200_000);
    const room = liveRoundOf(
      {
        ...view,
        segments: [],
        opening: {
          step: {
            step: 'prep',
            startedAt: at(0),
            endsAt,
            remainingMs: 1_200_000,
          },
          draw: null,
          canStrike: false,
          sides: null,
        },
      },
      aff.actorId,
      origin + 200_000,
    );
    assert({
      given: 'a debater 200 seconds into pre-round prep',
      should:
        'put them in prep on the time left, with no speech lit and the mic closed',
      actual: [room?.phase, room?.liveIndex, room?.clock, room?.micLive],
      expected: [
        'prep',
        -1,
        { kind: 'prep', label: 'Prep', remainingMs: 1_000_000 },
        false,
      ],
    });
  });

  test('prep', () => {
    const now = origin + startOf(4) + 20_000;
    const prepping: RoundView = {
      ...ran(4, true),
      checkpoint: {
        ...emptyRuntimeCheckpointFor({ sides: twoSides }),
        prep: {
          phase: 'running',
          side: 'affirmative',
          started_at: at(startOf(4)),
        },
      },
    };
    const mine = liveRoundOf(prepping, aff.actorId, now);
    const theirs = liveRoundOf(prepping, neg.actorId, now);
    assert({
      given: 'the affirmative 20 seconds into prep before the 1AR',
      should:
        'put the affirmative in prep on its prep clock with the 1AR lit, and show the negative waiting on Affirmative prep',
      actual: [
        mine?.phase,
        mine?.clock,
        mine?.liveIndex,
        prepOf(mine),
        theirs?.phase,
        theirs?.clock?.label,
      ],
      expected: [
        'prep',
        {
          kind: 'prep',
          label: 'Your prep',
          remainingMs: 220_000,
          note: 'Your microphone goes live when this prep ends.',
        },
        4,
        { affirmative: 220_000, negative: 240_000 },
        'waiting',
        'Affirmative prep',
      ],
    });
  });

  test('after the last speech', () => {
    const closedAt = startOf(rules.length);
    const room = liveRoundOf(
      {
        ...ran(rules.length, true),
        waitingOn: {
          state: 'human_window',
          // The deadline the server persisted at the freeze, never recomputed here.
          deadlineAt: new Date(origin + closedAt + 30 * 60_000).toISOString(),
        },
      },
      aff.actorId,
      origin + closedAt + 60_000,
    );
    assert({
      given: 'every speech closed a minute ago and no outcome yet',
      should:
        'enter judging with every speech past, the window clock 29 minutes from its end and closed mics',
      actual: [room?.phase, room?.liveIndex, room?.clock, room?.micLive],
      expected: [
        'judging',
        rules.length,
        { kind: 'judging', label: 'Judging window', remainingMs: 29 * 60_000 },
        false,
      ],
    });
  });

  test('after the last speech with no judge seat', () => {
    const room = liveRoundOf(
      unjudgedClosed(),
      aff.actorId,
      origin + startOf(rules.length) + 60_000,
    );
    assert({
      given: 'a zero-judge Round whose speeches closed a minute ago',
      should: 'close the speeches with no judge, ballots or judging clock',
      actual: [room?.phase, room?.judge, room?.ballots, room?.clock],
      expected: ['judging', null, null, null],
    });
  });

  test('a final speech that ran out', () => {
    const room = liveRoundOf(
      ran(rules.length),
      aff.actorId,
      origin + startOf(rules.length) + 120_000,
    );
    assert({
      given:
        'the last speech’s time expired two minutes ago, its interval still open',
      should:
        'enter judging with no invented window before the server names one',
      actual: [room?.phase, room?.clock],
      expected: ['judging', null],
    });
  });

  test('an AI judge has no human countdown', () => {
    const closedAt = startOf(rules.length);
    for (const state of ['ai_processing', 'ai_failed'] as const) {
      const room = liveRoundOf(
        {
          ...ran(rules.length, true),
          waitingOn:
            state === 'ai_processing'
              ? {
                  state,
                  deadlineAt: new Date(
                    origin + closedAt + 300_000,
                  ).toISOString(),
                }
              : { state },
        },
        aff.actorId,
        origin + closedAt + 60_000,
      );
      assert({
        given: `the server reporting ${state}`,
        should: 'carry that state and show no judging window',
        actual: [room?.phase, room?.clock, room?.judgingState],
        expected: ['judging', null, state],
      });
    }
  });

  test('an unreadable checkpoint', () => {
    const room = liveRoundOf(
      { ...ran(1), checkpoint: null },
      aff.actorId,
      origin + startOf(0) + 60_000,
    );
    assert({
      given: 'an active round whose stored checkpoint could not be read',
      should:
        'still open the room, waiting with nothing lit, no clock and no prep, rather than guess',
      actual: [room?.phase, room?.liveIndex, room?.clock, prepOf(room)],
      expected: ['waiting', -1, null, null],
    });
  });
});

describe('the post-round call', () => {
  const chosen = { ...asCompleted(view), postRoundCall: true };
  const cap = origin + postRoundCallPolicy.maxMs;

  test('who keeps the round room for the call', () => {
    assert({
      given:
        'a debater and the judge of a completed Round with the call, at its end and at its cap, and Rounds without one',
      should: 'keep the room for the debater alone, until the cap',
      actual: [
        isCallDebater(chosen, aff.actorId, origin),
        isCallDebater(chosen, aff.actorId, cap - 1),
        isCallDebater(chosen, aff.actorId, cap),
        isCallDebater(chosen, judge.actorId, origin),
        isCallDebater(asCompleted(view), aff.actorId, origin),
        isCallDebater(
          { ...asAbandoned(view), postRoundCall: true },
          aff.actorId,
          origin,
        ),
      ],
      expected: [true, true, false, false, false, false],
    });
  });

  test('the room during the call', () => {
    const room = postRoundCallRoundOf(chosen, aff.actorId, origin + 60_000);
    assert({
      given: 'a debater a minute into the call',
      should:
        'show every speech done, the call’s own clock, an open microphone and no ballots',
      actual: [
        room?.phase,
        room?.liveIndex,
        room?.clock,
        room?.micLive,
        room?.ballots,
        room?.self.id,
      ],
      expected: [
        'judging',
        rules.length,
        {
          kind: 'call',
          label: 'Call ends',
          remainingMs: postRoundCallPolicy.maxMs - 60_000,
          note: 'Round over · Not recorded',
        },
        true,
        null,
        aff.actorId,
      ],
    });
    assert({
      given: 'the call’s cap, and a Round with no call',
      should: 'have no room',
      actual: [
        postRoundCallRoundOf(chosen, aff.actorId, cap),
        postRoundCallRoundOf(asCompleted(view), aff.actorId, origin),
      ],
      expected: [null, null],
    });
  });
});

describe('liveRoundOf over the format’s own seats (TAB-6.17)', () => {
  const named: RoundView = {
    ...view,
    rules: {
      ...view.rules,
      sides: [
        { key: 'affirmative', label: 'Government', short: 'Gov' },
        { key: 'negative', label: 'Opposition', short: 'Opp' },
      ],
    },
  };
  const room = liveRoundOf(named, aff.actorId, origin);

  test('names and prep from the declared sides', () => {
    assert({
      given: 'a format that names its sides Government and Opposition',
      should:
        'label the seat, every other seat, the Room tab and each side’s prep by those names',
      actual: {
        self: [room?.self.sideLabel, room?.self.sideShort],
        others: room?.others.map((other) => [other.name, other.sideLabel]),
        groups: room?.groups.map((group) => group.title),
        prep: room?.prep?.map((side) => side.label),
      },
      expected: {
        self: ['Government', 'Gov'],
        others: [['Practice bot', 'Opposition']],
        groups: ['Government', 'Opposition', 'Judge'],
        prep: ['Government', 'Opposition'],
      },
    });
  });
});

test('who holds the floor is read from the view, and an unreadable checkpoint names nobody (FAST-6)', () => {
  const speaking = ran(1);
  const atMs = instantMs(at(startOf(0) + 1000));
  assert({
    given:
      'an own speech under way, and the same view with no readable checkpoint',
    should: 'name the speaker, then nobody',
    actual: [
      floorHoldersAt(speaking, atMs).length,
      floorHoldersAt({ ...speaking, checkpoint: null }, atMs),
    ],
    expected: [1, []],
  });
});
