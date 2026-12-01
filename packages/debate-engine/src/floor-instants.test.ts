import { roundStartPolicy } from '@daisy/protocol/round-start-policy';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  floorBoundaries,
  floorDueAt,
  nextFloorInstant,
  type FloorClock,
} from './floor-instants';

setupRitewayBun();

const at = (ms: number) => new Date(ms).toISOString();
const clock = (lastSegment: FloorClock['lastSegment']): FloorClock => ({
  startedAt: at(0),
  countdownMs: 1_000,
  segmentTotal: 3,
  prepBudgetMs: null,
  interjection: null,
  activePrep: null,
  stops: [],
  prepEndedAt: null,
  startGateAt: null,
  hold: null,
  segmentCount: 1,
  lastSegment,
});

test('the floor is due at the latest committed change, never a future one', () => {
  const yielded = clock({
    startedAt: at(5_000),
    endedAt: at(8_000),
    durationMs: 60_000,
    returnedMs: 0,
  });
  assert({
    given: 'a yield committed, its countdown still running',
    should: 'be due at the yield',
    actual: floorDueAt(yielded, 8_500),
    expected: 8_000,
  });
  assert({
    given: 'that countdown over',
    should: 'be due at the boundary, not when anyone noticed',
    actual: floorDueAt(yielded, 9_400),
    expected: 9_000,
  });
  assert({
    given: 'an open speech past its time',
    should: 'be due when its time ran out',
    actual: floorDueAt(
      clock({
        startedAt: at(5_000),
        endedAt: null,
        durationMs: 2_000,
        returnedMs: 0,
      }),
      7_100,
    ),
    expected: 7_000,
  });
  assert({
    given: 'a Round with nothing committed yet',
    should: 'have no due instant',
    actual: floorDueAt(
      { ...clock(null), startedAt: null, segmentCount: 0 },
      100,
    ),
    expected: null,
  });
});

test('prep ending moves the floor, so its lag is not counted from the last speech', () => {
  assert({
    given: 'prep that ended 100 ms ago, long after the last speech ended',
    should: 'read the floor change at prep ending',
    actual: floorDueAt(
      {
        ...clock(null),
        lastSegment: {
          startedAt: at(0),
          endedAt: at(10_000),
          durationMs: 10_000,
          returnedMs: 0,
        },
        segmentCount: 1,
        segmentTotal: 2,
        prepEndedAt: at(60_000),
      },
      60_100,
    ),
    expected: 60_000,
  });
});

test('a hold moves every wait', () => {
  const stop = { from: at(5_000), to: at(65_000) };
  const gap: FloorClock = {
    ...clock(null),
    segmentCount: 0,
    countdownMs: 10_000,
  };
  assert({
    given: 'a countdown a closed hold interrupted',
    should: 'be due that much later',
    actual: floorBoundaries({ ...gap, stops: [stop] }),
    expected: [70_000 - roundStartPolicy.microphoneLeadMs, 70_000],
  });
  assert({
    given: 'prep a closed hold interrupted',
    should: 'be due that much later',
    actual: floorBoundaries({
      ...gap,
      stops: [stop],
      prepBudgetMs: 20_000,
      activePrep: { startedAt: at(0), consumedMs: 0 },
    }),
    expected: [80_000],
  });
  assert({
    given: 'prep that ended, with a hold after it ended',
    should: 'read a move only at the clock, one lead and the hold later',
    actual: floorBoundaries({
      ...gap,
      stops: [{ from: at(500), to: at(60_500) }],
      prepEndedAt: at(0),
    }),
    expected: [60_000 + roundStartPolicy.microphoneLeadMs],
  });
  assert({
    given: 'a Round held, then counting down to resume',
    should: 'have no boundary, then only the countdown end',
    actual: [
      floorBoundaries({ ...gap, hold: { resumesAt: null } }),
      floorBoundaries({ ...gap, hold: { resumesAt: at(90_000) } }),
    ],
    expected: [[], [90_000]],
  });
  assert({
    given: 'a start gate holding the clock past its due',
    should: 'read a move at the gate instant, not the due',
    actual: floorBoundaries({ ...gap, startGateAt: at(10_700) }),
    expected: [10_000 - roundStartPolicy.microphoneLeadMs, 10_700],
  });
});

test('the next floor instant is the first one after now, as time alone has moved the clock', () => {
  const lead = roundStartPolicy.microphoneLeadMs;
  const speaking = clock({
    startedAt: at(5_000),
    endedAt: null,
    durationMs: 60_000,
    returnedMs: 0,
  });
  assert({
    given: 'an open speech',
    should: 'be its end',
    actual: nextFloorInstant(speaking, 6_000),
    expected: 65_000,
  });
  assert({
    given: 'an open speech with an accepted point ending sooner',
    should: "be the point's end",
    actual: nextFloorInstant(
      { ...speaking, interjection: { grantedAt: at(5_500), endsAtMs: 20_000 } },
      6_000,
    ),
    expected: 20_000,
  });
  assert({
    given: 'an open speech whose end passed with nothing committed',
    should: "be the next speaker's microphone lead, then the clock",
    actual: [
      nextFloorInstant({ ...speaking, countdownMs: 10_000 }, 65_100),
      nextFloorInstant({ ...speaking, countdownMs: 10_000 }, 75_000 - lead),
    ],
    expected: [75_000 - lead, 75_000],
  });
  assert({
    given: 'the last speech, its end passed with nothing committed',
    should: 'be the media window closing',
    actual: nextFloorInstant({ ...speaking, segmentTotal: 1 }, 65_100) !== null,
    expected: true,
  });
  assert({
    given: 'prep whose budget ran out with nothing committed',
    should: 'be the clock, one microphone lead after it ran out',
    actual: nextFloorInstant(
      {
        ...clock({
          startedAt: at(0),
          endedAt: at(1_000),
          durationMs: 1_000,
          returnedMs: 0,
        }),
        prepBudgetMs: 10_000,
        activePrep: { startedAt: at(2_000), consumedMs: 0 },
      },
      12_100,
    ),
    expected: 12_000 + lead,
  });
  assert({
    given: 'a Round held with no countdown to resume',
    should: 'have no instant',
    actual: nextFloorInstant({ ...speaking, hold: { resumesAt: null } }, 6_000),
    expected: null,
  });
  assert({
    given: 'a Round over, every segment ended and its media window passed',
    should: 'have no instant',
    actual: nextFloorInstant(
      {
        ...clock({
          startedAt: at(0),
          endedAt: at(1_000),
          durationMs: 1_000,
          returnedMs: 0,
        }),
        segmentTotal: 1,
      },
      10_000_000,
    ),
    expected: null,
  });
});

test("a point's acceptance moves the floor, so its lag is not counted from the speech's start", () => {
  assert({
    given: 'a point accepted at 20 s inside a speech that started at 5 s',
    should: 'read the floor change at the acceptance',
    actual: floorDueAt(
      {
        ...clock({
          startedAt: at(5_000),
          endedAt: null,
          durationMs: 60_000,
          returnedMs: 0,
        }),
        interjection: { grantedAt: at(20_000), endsAtMs: 35_000 },
      },
      20_100,
    ),
    expected: 20_000,
  });
});

test('a bench question that stops the clock moves the floor at its own end, then at the speech’s moved end (ADR 0939)', () => {
  // A 60 s speech from 5 s; a judge's 30 s stopping question granted at 20 s
  // reserves its whole maximum on the row, so the stored due is 95 s.
  const stopped = clock({
    startedAt: at(5_000),
    endedAt: null,
    durationMs: 60_000,
    returnedMs: 30_000,
  });
  assert({
    given:
      'the question still speaking, then the same speech once it ran its full 30 s and the row was settled',
    should:
      'be the question’s end first, never the reserved speech end, and then the speech’s end moved by the stop',
    actual: [
      nextFloorInstant(
        {
          ...stopped,
          interjection: { grantedAt: at(20_000), endsAtMs: 50_000 },
        },
        25_000,
      ),
      nextFloorInstant(stopped, 50_000),
    ],
    expected: [50_000, 95_000],
  });
});
