import { instantMs } from '@daisy/clock';
import { attendanceInvariantFixtures } from './invariants-attendance';
import { invariantIdOf as invariantId } from './invariant-error';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  oneOnOneDefinition,
  oneOnOneSettings,
} from '@daisy/db/reference-formats';
import {
  createRoundRuntime,
  debateInvariantIds,
  rateDebate,
  ratePeriod,
  resolveRoomConfiguration,
} from '@daisy/debate-engine';
import { roundPositionAt } from '@daisy/debate-engine/position';
import {
  affirmativeSide,
  judgeSeat,
  negativeSide,
  sideSeat,
  twoSides,
} from '@daisy/protocol/seats';
import {
  daisyWinnerBallot,
  panelRuleFor,
} from '@daisy/protocol/ballot-definition';
import {
  emptyRuntimeCheckpointFor,
  type RoundStatus,
} from '@daisy/protocol/round';
import {
  type HydratedSegment,
  type RoundParticipantSeat,
} from '@daisy/protocol/runtime';
import { type RoundLifecycle } from '@daisy/protocol/round-lifecycle';
import { type RoundRules } from '@daisy/protocol/format';

const root = resolve(import.meta.dir, '..');
const t0 = '2026-01-01T00:00:00.000Z';
const roundId = 'k2v9x0f4m8q3w1z7c5n6b4d2';
const person = 'a7b3c9d1e5f2k4m6n8p1r3t5';
const opponent = 'c8d4e2f6a1b3k5m7n9p2r4t6';
const judge = 'd5e8f2a4c6b1k3m7n9p2r4t6';

/** The one-on-one casual rules the fixtures drive; throws when refused. */
const rules = (config = oneOnOneSettings): RoundRules => {
  const outcome = resolveRoomConfiguration(oneOnOneDefinition, config);
  if (!outcome.ok) throw new Error(outcome.refusal.message);
  return outcome.rules;
};

const seats: readonly RoundParticipantSeat[] = [
  {
    id: 'm3w8k1z5c9b2n7p4r6t0v2x4',
    actorId: person,
    kind: 'human',
    seat: sideSeat(affirmativeSide),
  },
  {
    id: 'q5x2v8t0r4p6n2b8c1z7k3m9w',
    actorId: opponent,
    kind: 'human',
    seat: sideSeat(negativeSide),
  },
  {
    id: 'd6y3h9j1f5a7s3g8l2q6e4u0i',
    actorId: judge,
    kind: 'human',
    seat: judgeSeat(),
  },
];

const freshCheckpoint = emptyRuntimeCheckpointFor({ sides: twoSides });

/** The AC, closed, so the fixture stands where the AC's own speaker does. */
const closedAc: readonly HydratedSegment[] = [
  {
    id: 'segment-1',
    sequence: 0,
    type: 'speech',
    rulesSegmentKey: 'AC',
    startedAt: t0,
    endedAt: '2026-01-01T00:05:00.000Z',
    durationMs: 300_000,
    returnedMs: 0,
  },
];

/** The lifecycle a Round in `status` holds, started and ended at the fixture instant. */
const lifecycleIn = (status: RoundStatus): RoundLifecycle => {
  const none = { completedAt: null, outcome: null } as const;
  switch (status) {
    case 'opening':
      return { status, startedAt: null, ...none };
    case 'active':
      return { status, startedAt: t0, ...none };
    case 'completed':
    case 'abandoned':
      return { status, startedAt: t0, completedAt: t0, outcome: null };
  }
};

/** One runtime, driven only as far as the fixture needs. */
const round = (input: {
  readonly status?: RoundStatus;
  readonly segments?: readonly HydratedSegment[];
  readonly checkpoint?: unknown;
  readonly participants?: readonly RoundParticipantSeat[];
  readonly rules?: RoundRules;
}) =>
  createRoundRuntime({
    round: {
      id: roundId,
      botInterjections: false,
      // Web governs throughout: no outage holds the Round (ADR 0968).
      control: { governedUntil: null, lapses: [], confirmedUntil: null },
      ...lifecycleIn(input.status ?? 'opening'),
      currentStage:
        input.status !== 'active'
          ? null
          : (input.segments ?? []).some((row) => row.endedAt === null)
            ? 'live'
            : 'countdown',
    },
    rules: input.rules ?? rules(),
    participants: input.participants ?? seats,
    checkpoint: input.checkpoint ?? freshCheckpoint,
    segments: input.segments ?? [],
    nextSegmentId: () => 'segment-fixture',
  });

export type InvariantSpecEntry = {
  readonly id: string;
  readonly check: string;
  readonly testReference: {
    readonly path: string;
    readonly name: string;
  };
};

export type InvariantSpec = {
  readonly version: number;
  readonly invariants: readonly InvariantSpecEntry[];
};

export type InvariantResult = {
  readonly id: string;
  readonly status: 'pass' | 'fail';
  readonly detail: string;
};

export type InvariantReport = {
  readonly ok: boolean;
  readonly issues: readonly string[];
  readonly results: readonly InvariantResult[];
};

type Fixture = () => void;
type TestSources = Readonly<Record<string, string>>;

const fixtures: Readonly<Record<string, Fixture>> = {
  ...attendanceInvariantFixtures(rules, seats),
  'panel-played-round': () =>
    round({ status: 'active' }).completePanel({
      now: t0,
      judging: {
        ballot: daisyWinnerBallot,
        panel: panelRuleFor(daisyWinnerBallot),
      },
      ballots: [],
      completeness: 'complete',
      panel: { humanWindow: null, aiSeats: [] },
    }),
  'lifecycle-matches-status': () =>
    roundPositionAt({
      round: {
        status: 'completed',
        startedAt: null,
        completedAt: t0,
        outcome: null,
      },
      rules: rules(),
      checkpoint: freshCheckpoint,
      segments: [],
      nowMs: instantMs(t0),
    }),
  'stage-matches-clock': () =>
    createRoundRuntime({
      round: {
        id: roundId,
        botInterjections: false,
        // Web governs throughout: no outage holds the Round (ADR 0968).
        control: { governedUntil: null, lapses: [], confirmedUntil: null },
        ...lifecycleIn('active'),
        currentStage: 'live',
      },
      rules: rules(),
      participants: seats,
      checkpoint: freshCheckpoint,
      segments: [],
      nextSegmentId: () => 'segment-fixture',
    }),
  'completed-is-terminal': () =>
    round({ status: 'completed' }).execute({
      command: { type: 'yield', sequence: 0 },
      actorId: null,
      now: t0,
    }),
  'segment-matches-rules': () =>
    round({
      status: 'active',
      segments: [{ ...closedAc[0]!, durationMs: 299_000 }],
    }),
  'live-open-segment-count': () =>
    round({
      status: 'active',
      segments: [
        { ...closedAc[0]!, endedAt: null },
        {
          id: 'segment-2',
          sequence: 1,
          type: 'cross_ex',
          rulesSegmentKey: 'CX1',
          startedAt: '2026-01-01T00:05:00.000Z',
          endedAt: null,
          durationMs: 120_000,
          returnedMs: 0,
        },
      ],
    }),
  'seats-complete': () =>
    round({
      participants: [seats[0]!, seats[2]!],
    }).activate({ at: t0, now: t0 }),
  'prep-requires-capability': () =>
    round({
      status: 'active',
      rules: rules({ ...oneOnOneSettings, inRoundPrep: { enabled: false } }),
    }).execute({
      command: { type: 'start_prep', sequence: 0 },
      actorId: person,
      now: t0,
    }),
  'prep-requires-spendable-segment': () =>
    // After the AC, prep would be for CX1: not a segment prep is spent before.
    round({ status: 'active', segments: closedAc }).execute({
      command: { type: 'start_prep', sequence: 1 },
      actorId: opponent,
      now: t0,
    }),
  'prep-requires-budget': () =>
    round({
      status: 'active',
      checkpoint: {
        ...freshCheckpoint,
        prep_consumed_ms: { [affirmativeSide]: 240_000, [negativeSide]: 0 },
      },
    }).execute({
      command: { type: 'start_prep', sequence: 0 },
      actorId: person,
      now: t0,
    }),
  'speech-requires-prep': () =>
    round({ status: 'active' }).execute({
      command: { type: 'start_speech', sequence: 0 },
      actorId: person,
      now: t0,
    }),
  'yield-requires-floor': () =>
    round({ status: 'active' }).execute({
      command: { type: 'yield', sequence: 0 },
      actorId: person,
      now: t0,
    }),
  // Cross-examination is questioning, not a speech: it takes no points of information.
  'interjection-requires-policy': () =>
    round({
      status: 'active',
      segments: [
        closedAc[0]!,
        {
          id: 'segment-2',
          sequence: 1,
          type: 'cross_ex',
          rulesSegmentKey: 'CX1',
          startedAt: '2026-01-01T00:05:00.000Z',
          endedAt: null,
          durationMs: 120_000,
          returnedMs: 0,
        },
      ],
    }).execute({
      command: { type: 'request_floor', sequence: 1, kind: 'poi' },
      actorId: person,
      now: '2026-01-01T00:05:10.000Z',
    }),
  'rating-state-bounded': () =>
    rateDebate({
      [affirmativeSide]: {
        state: { rating: 1500, deviation: 0, volatility: 0.06 },
        lastRatedAt: null,
      },
      [negativeSide]: {
        state: { rating: 1500, deviation: 350, volatility: 0.06 },
        lastRatedAt: null,
      },
      outcome: { kind: 'winner', side: affirmativeSide },
      occurredAt: t0,
    }),
  'rating-volatility-converges': () =>
    ratePeriod(
      { rating: 1500, deviation: 200, volatility: 0.06 },
      [{ opponent: { rating: 1700, deviation: 300 }, score: 1 }],
      { tau: 0.5, epsilon: 1e-6, maxIterations: 0 },
    ),
};

const registryIds = Object.values(debateInvariantIds);

export function checkInvariantSpec(
  spec: InvariantSpec,
  registeredIds: readonly string[] = registryIds,
  sources: TestSources = {},
): readonly string[] {
  const specIds = spec.invariants.map(({ id }) => id);
  const issues = [
    ...(spec.version === 1
      ? []
      : [`spec: unsupported version ${spec.version}`]),
    ...specIds
      .filter((id, index) => specIds.indexOf(id) !== index)
      .map((id) => `spec: duplicate invariant entry ${id}`),
    ...registeredIds
      .filter((id) => !specIds.includes(id))
      .map((id) => `registry: missing spec entry for ${id}`),
    ...specIds
      .filter((id) => !registeredIds.includes(id))
      .map((id) => `registry: unknown spec entry ${id}`),
    ...spec.invariants
      .filter(({ check }) => fixtures[check] === undefined)
      .map(({ check }) => `check: ${check} has no registered fixture`),
    ...spec.invariants.flatMap(({ id, testReference }) => {
      const source = sources[testReference.path];
      return source === undefined
        ? [`test-reference: ${testReference.path} is unavailable`]
        : [
            ...(source.includes(testReference.name)
              ? []
              : [
                  `test-reference: ${testReference.name} is absent from ${testReference.path}`,
                ]),
            ...(source.includes(id)
              ? []
              : [`test-reference: ${id} is absent from ${testReference.path}`]),
          ];
    }),
  ];
  return [...new Set(issues)].sort();
}

function runFixture(entry: InvariantSpecEntry): InvariantResult {
  const fixture = fixtures[entry.check];
  if (fixture === undefined)
    return { id: entry.id, status: 'fail', detail: 'fixture unavailable' };
  try {
    fixture();
    return {
      id: entry.id,
      status: 'fail',
      detail: 'fixture completed without an invariant violation',
    };
  } catch (error) {
    const actual = invariantId(error);
    return actual === entry.id
      ? { id: entry.id, status: 'pass', detail: entry.check }
      : {
          id: entry.id,
          status: 'fail',
          detail: `expected ${entry.id}, got ${actual ?? 'no invariant ID'}`,
        };
  }
}

export function runInvariantChecks(
  spec: InvariantSpec,
  registered = registryIds,
): InvariantReport {
  const results = registered.map((id) => {
    const entry = spec.invariants.find((candidate) => candidate.id === id);
    return entry === undefined
      ? {
          id,
          status: 'fail' as const,
          detail: 'missing spec entry',
        }
      : runFixture(entry);
  });
  return {
    ok: results.every(({ status }) => status === 'pass'),
    issues: [],
    results,
  };
}

export function formatInvariantReport(
  report: InvariantReport,
  json: boolean,
): string {
  if (json) return `${JSON.stringify(report, null, 2)}\n`;
  return [
    `Daisy invariants: ${report.ok ? 'PASS' : 'FAIL'}`,
    ...report.issues.map((issue) => `FAIL ${issue}`),
    ...report.results.map(
      ({ id, status, detail }) =>
        `${status === 'pass' ? 'PASS' : 'FAIL'} ${id}: ${detail}`,
    ),
    '',
  ].join('\n');
}

async function readSpec(): Promise<InvariantSpec> {
  return JSON.parse(
    await readFile(resolve(root, 'spec/invariants.json'), 'utf8'),
  ) as InvariantSpec;
}

async function readTestSources(spec: InvariantSpec): Promise<TestSources> {
  const paths = [
    ...new Set(spec.invariants.map(({ testReference }) => testReference.path)),
  ];
  const entries = await Promise.all(
    paths.map(
      async (path) =>
        [path, await readFile(resolve(root, path), 'utf8')] as const,
    ),
  );
  return Object.fromEntries(entries);
}

if (import.meta.main) {
  try {
    const spec = await readSpec();
    const sources = await readTestSources(spec);
    const issues = checkInvariantSpec(spec, registryIds, sources);
    const checks = runInvariantChecks(spec);
    const report = {
      ...checks,
      ok: issues.length === 0 && checks.ok,
      issues,
    };
    process.stdout.write(
      formatInvariantReport(report, Bun.argv.includes('--json')),
    );
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    const report: InvariantReport = {
      ok: false,
      issues: [error instanceof Error ? error.message : 'unable to load spec'],
      results: [],
    };
    process.stdout.write(
      formatInvariantReport(report, Bun.argv.includes('--json')),
    );
    process.exitCode = 1;
  }
}
