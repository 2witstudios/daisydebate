import type { RoundControl, HydratedSegment } from '@daisy/protocol/runtime';
import type { RuntimeCheckpoint } from '@daisy/protocol/round';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createRoundRuntime } from './round-runtime';
import {
  emptyCheckpoint,
  hydratedRound,
  lifecycleIn,
  oneOnOneRules,
  oneOnOneSeats,
  roundAt,
} from './runtime.test-support';
setupRitewayBun();

const rules = oneOnOneRules();
const first = rules.segments[0]!;
const second = 1_000;
const START = 10 * second;
/** Web's governance lapsed 90 s into the first speech, 3 s after its last confirmed audio. */
const LAPSE = 100 * second;
const CONFIRMED = 97 * second;
const DUE = START + first.durationMs;

const speech = (over: Partial<HydratedSegment> = {}): HydratedSegment => ({
  id: 'segment-1',
  sequence: 0,
  type: first.type,
  rulesSegmentKey: first.key,
  startedAt: roundAt(START),
  endedAt: null,
  durationMs: first.durationMs,
  returnedMs: 0,
  ...over,
});

/** Governance renewed past every step these tests take. */
const GOVERNING = 10_000 * second;
/** Web lapsed at `from`, and governs again from `to` (null: not yet). */
const lapse = (to: number | null, from = LAPSE): RoundControl =>
  to === null
    ? {
        governedUntil: roundAt(from),
        lapses: [],
        confirmedUntil: roundAt(CONFIRMED),
      }
    : {
        governedUntil: roundAt(GOVERNING),
        lapses: [{ from: roundAt(from), to: roundAt(to) }],
        confirmedUntil: roundAt(CONFIRMED),
      };

const runtimeOf = (
  control: RoundControl,
  checkpoint: unknown = emptyCheckpoint,
  segments: readonly HydratedSegment[] = [speech()],
) =>
  createRoundRuntime({
    round: hydratedRound(
      lifecycleIn('active'),
      { rules, checkpoint, segments },
      false,
      control,
    ),
    rules,
    participants: oneOnOneSeats,
    checkpoint,
    segments,
    nextSegmentId: () => 'segment-new',
  });

test('a lapse still in progress holds the Round from its instant (LAUNCH-8.1)', () => {
  const runtime = runtimeOf(lapse(null));
  const projection = runtime.tick(roundAt(DUE + 60 * second));
  assert({
    given:
      'web gone since 90 s into a speech, and a step long past the speech’s end',
    should:
      'hold the clock at the lapse with the last confirmed audio as the resume point, and close no speech',
    actual: {
      incident: runtime.checkpoint().incident,
      closes: projection.segmentCloses,
      speaking: projection.speakingChanges,
    },
    expected: {
      incident: {
        phase: 'paused',
        since: roundAt(LAPSE),
        cause: 'control_unreachable',
        resume_point: roundAt(CONFIRMED),
      },
      closes: [],
      speaking: [
        { kind: 'close', segmentId: 'segment-1', at: roundAt(CONFIRMED) },
      ],
    },
  });
});

test('a read sees the hold before any step takes it', () => {
  const runtime = runtimeOf(lapse(null));
  const position = runtime.position(roundAt(DUE + 60 * second));
  assert({
    given: 'a lapse in progress and only a read of the Round',
    should: 'show the speech still open and the Round held',
    actual: {
      open: position.openSegment?.key,
      incident: position.incident.phase,
    },
    expected: { open: first.key, incident: 'paused' },
  });
});

test('web back within the bound resumes the speech with its time returned (LAUNCH-8.2)', () => {
  const back = LAPSE + 40 * second;
  const runtime = runtimeOf(lapse(back));
  const projection = runtime.tick(roundAt(back + 10 * second));
  const { incident, clock_stops } = runtime.checkpoint();
  assert({
    given: 'web governing again 40 s after the lapse, and a step 10 s later',
    should:
      'count down 5 s from web’s return, then run the speech with the time since the resume point returned',
    actual: {
      incident,
      clock_stops,
      returns: projection.segmentReturns,
      changes: projection.incidentChanges?.map((change) => change.kind),
    },
    expected: {
      incident: { phase: 'none' },
      clock_stops: [{ from: roundAt(LAPSE), to: roundAt(back + 5 * second) }],
      returns: [{ id: 'segment-1', returnedMs: back + 5 * second - CONFIRMED }],
      changes: ['opened', 'resumed'],
    },
  });
});

test('a hold already taken is not taken again', () => {
  const back = LAPSE + 40 * second;
  const resumed = runtimeOf(lapse(back));
  resumed.tick(roundAt(back + 10 * second));
  const returnedMs = back + 5 * second - CONFIRMED;
  const later = runtimeOf(lapse(back), resumed.checkpoint(), [
    speech({ returnedMs }),
  ]);
  const projection = later.tick(roundAt(back + 20 * second));
  assert({
    given: 'a Round that has resumed from the lapse its control still reports',
    should: 'leave the incident alone',
    actual: {
      incident: later.checkpoint().incident,
      changes: projection.incidentChanges ?? [],
    },
    expected: { incident: { phase: 'none' }, changes: [] },
  });
});

test('web back past the recovery bound ends the Round as the platform’s (LAUNCH-8.2)', () => {
  const back = LAPSE + 95 * second;
  const runtime = runtimeOf(lapse(back));
  const projection = runtime.tick(roundAt(back + 1 * second));
  assert({
    given: 'web governing again 95 s after the lapse',
    should: 'end the Round at web’s return, as the platform’s',
    actual: {
      status: projection.round?.status,
      changes: projection.incidentChanges?.map((change) => change.kind),
    },
    expected: { status: 'abandoned', changes: ['opened', 'ended'] },
  });
});

const counting = (until: number): RuntimeCheckpoint => ({
  ...emptyCheckpoint,
  incident: {
    phase: 'resuming',
    since: roundAt(50 * second),
    cause: 'room_retired',
    resume_point: roundAt(47 * second),
    until: roundAt(until),
  },
});

test('a lapse that ended before a countdown began leaves the countdown alone', () => {
  // The countdown began at 145 s, after web governed again at 120 s.
  const runtime = runtimeOf(lapse(120 * second), counting(150 * second), [
    speech({ endedAt: null }),
  ]);
  runtime.tick(roundAt(148 * second));
  assert({
    given: 'a countdown begun after the lapse it saw had ended',
    should: 'keep counting down',
    actual: runtime.checkpoint().incident.phase,
    expected: 'resuming',
  });
});

test('a lapse during a countdown holds the same incident again', () => {
  const runtime = runtimeOf(lapse(null, 147 * second), counting(150 * second));
  runtime.tick(roundAt(170 * second));
  assert({
    given: 'web’s governance lapsing 2 s into a countdown',
    should: 'hold the Round again under the incident it was resuming from',
    actual: runtime.checkpoint().incident,
    expected: {
      phase: 'paused',
      since: roundAt(50 * second),
      cause: 'room_retired',
      resume_point: roundAt(47 * second),
    },
  });
});

test('a Round web governed throughout is untouched', () => {
  const runtime = runtimeOf({
    governedUntil: roundAt(GOVERNING),
    lapses: [],
    confirmedUntil: null,
  });
  const projection = runtime.tick(roundAt(DUE + 1 * second));
  assert({
    given: 'no lapse and a step past the speech’s end',
    should: 'close the speech at its end as ever',
    actual: projection.segmentCloses.map((close) => close.endedAt),
    expected: [roundAt(DUE)],
  });
});

test('two lapses the Round was not stepped between are each held, and only the time lost comes back (review: codex P2, /review major)', () => {
  // Out 100–140 s, back for 10 s with no step of this Round, out again 150–160 s.
  const runtime = runtimeOf({
    governedUntil: roundAt(GOVERNING),
    lapses: [
      { from: roundAt(LAPSE), to: roundAt(140 * second) },
      { from: roundAt(150 * second), to: roundAt(160 * second) },
    ],
    confirmedUntil: roundAt(CONFIRMED),
  });
  const projection = runtime.tick(roundAt(200 * second));
  const { incident, clock_stops } = runtime.checkpoint();
  // Heard to 97 s. Nothing was confirmed in 145–150 s, so the second hold resumes from
  // the first resume and hands those 5 s back too: only 165–200 s has run since 97 s.
  assert({
    given:
      'a speech last heard at 97 s, held twice, and read at 200 s after both',
    should:
      'have run only while it was not held: the second hold resumes from the first resume, never from the stale audio before it',
    actual: runtime.position(roundAt(200 * second)).openSegment?.remainingMs,
    expected: first.durationMs - (CONFIRMED - START) - 35 * second,
  });
  assert({
    given:
      'two lapses, the second beginning 5 s after the first one’s countdown ended',
    should:
      'hold the speech through the first, resume it, then hold it again through the second, returning the time of both',
    actual: {
      incident,
      clock_stops,
      changes: projection.incidentChanges?.map((change) => change.kind),
    },
    expected: {
      incident: { phase: 'none' },
      clock_stops: [
        { from: roundAt(LAPSE), to: roundAt(145 * second) },
        { from: roundAt(150 * second), to: roundAt(165 * second) },
      ],
      changes: ['opened', 'resumed', 'opened', 'resumed'],
    },
  });
});

test('a second lapse inside the first one’s countdown holds the same incident on', () => {
  const runtime = runtimeOf({
    governedUntil: roundAt(GOVERNING),
    lapses: [
      { from: roundAt(LAPSE), to: roundAt(140 * second) },
      { from: roundAt(143 * second), to: roundAt(160 * second) },
    ],
    confirmedUntil: roundAt(CONFIRMED),
  });
  runtime.tick(roundAt(200 * second));
  assert({
    given: 'web lapsing again 3 s into the first countdown',
    should:
      'keep one hold from the first lapse and count down from the second return',
    actual: runtime.checkpoint().clock_stops,
    expected: [{ from: roundAt(LAPSE), to: roundAt(165 * second) }],
  });
});
