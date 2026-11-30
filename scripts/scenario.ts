import { invariantIdOf as invariantId } from './invariant-error';
import { fixedIds, type IdGenerator } from '@daisy/clock';
import {
  foundationSettings,
  oneOnOneRankedSettings,
  referenceFormats,
} from '@daisy/db/reference-formats';
import {
  createRoundRuntime,
  resolveRoomConfiguration,
  type RoundCommand,
  type RoundPosition,
} from '@daisy/debate-engine';
import {
  daisyBallotFor,
  panelRuleFor,
} from '@daisy/protocol/ballot-definition';
import {
  emptyRuntimeCheckpointFor,
  type RoundStage,
} from '@daisy/protocol/round';
import {
  isJudgeSeat,
  judgeSeat,
  sideSeat,
  type SeatRef,
  type SideKey,
} from '@daisy/protocol/seats';
import {
  type HydratedSegment,
  type RoundParticipantSeat,
  type RoundProjection,
} from '@daisy/protocol/runtime';
import { type RoundOutcome } from '@daisy/protocol/round-outcome';
import { type RoundPanelCompletion } from '@daisy/protocol/round-panel-completion';
import { type RoundRules } from '@daisy/protocol/format';

/** The reference formats a scenario plays, each with its sanctioned config. */
const scenarioConfigs = {
  foundation: foundationSettings,
  'one-on-one': oneOnOneRankedSettings,
} as const;
type ScenarioFormat = keyof typeof scenarioConfigs;

/** The one compiler: a format's rules and its seat order, sides then judges. */
function resolveFormat(formatId: ScenarioFormat) {
  const format = referenceFormats.find((row) => row.id === formatId);
  if (!format) throw new Error(`${formatId} format seed missing`);
  const outcome = resolveRoomConfiguration(
    format.definition,
    scenarioConfigs[formatId],
  );
  if (!outcome.ok) throw new Error(outcome.refusal.message);
  const { rules } = outcome;
  const seats: readonly SeatRef[] = [
    ...rules.sides.flatMap(({ key }) =>
      Array.from({ length: rules.seats.sides[key] ?? 0 }, (_, slot) =>
        sideSeat(key, slot),
      ),
    ),
    ...Array.from({ length: rules.seats.judges }, (_, slot) => judgeSeat(slot)),
  ];
  return { rules, seats };
}

export type ScenarioAction =
  | {
      readonly type: 'command';
      readonly command: RoundCommand;
      /** The acting participant, 1-based in seat order; null acts as the service. */
      readonly actor: number | null;
    }
  /** The Round's opening has run: it starts now. */
  | { readonly type: 'start-round' }
  | { readonly type: 'tick'; readonly atMs: number }
  | {
      /** Each judge's submitted ruling; the engine derives the outcome that completes the Round. */
      readonly type: 'ballots';
      readonly rulings: readonly {
        /** The judge's seat, 1-based in seat order. */
        readonly judge: number;
        readonly winner: SideKey;
      }[];
    }
  | {
      readonly type: 'expect-rejection';
      readonly operation: Exclude<
        ScenarioAction,
        { readonly type: 'expect-rejection' }
      >;
      readonly invariantId: string;
    };

/**
 * The fixed identity list every foundation scenario starts from: the round
 * id, then one actor and one seat id per seat, then the ids the runtime mints
 * for each segment row it opens. Fixed cuid2 values (ADR 0018) make a run
 * byte-identical, and the shared list lives here so the five scenarios differ
 * only in what they do.
 */
export const foundationScenarioIds = [
  'k2v9x0f4m8q3w1z7c5n6b4d2',
  'a7b3c9d1e5f2k4m6n8p1r3t5',
  'c8d4e2f6a1b3k5m7n9p2r4t6',
  'd5e8f2a4c6b1k3m7n9p2r4t6',
  'f1a3b5c7d9e2f4a6b8c1d3e5',
  'a1b2c3d4e5f6a7b8c9d0e1f2',
  'e1f2a3b4c5d6e7f8a9b0c1d2',
  'b0c1d2e3f4a5b6c7d8e9f0a1',
] as const satisfies readonly [string, ...string[]];

/** What the round actually did, and what a scenario asserts against. */
export type ScenarioObservation = {
  readonly id: string;
  readonly status: 'opening' | 'active' | 'completed' | 'abandoned';
  readonly stage: RoundStage | null;
  readonly outcome: RoundOutcome | null;
  /** The segment keys that opened, in order. */
  readonly opened: readonly string[];
};

export type DebateScenario = {
  readonly name: string;
  readonly given: {
    /** The reference format played; foundation when omitted. */
    readonly format?: ScenarioFormat;
    /** Round id, then the seat actors, the seat ids, then the segments. */
    readonly ids: readonly [string, ...string[]];
  };
  readonly when: readonly ScenarioAction[];
  readonly unsupported?: string;
  readonly expect: ScenarioObservation;
  readonly verify?: (facts: ScenarioFacts) => void;
};

export type ScenarioFacts = {
  readonly rules: RoundRules;
  readonly participants: readonly RoundParticipantSeat[];
  readonly segments: readonly HydratedSegment[];
  readonly nowMs: number;
};

export type ScenarioExpectationReport = {
  readonly type: 'scenario-expectation-failed';
  readonly scenario: string;
  readonly step: keyof DebateScenario['expect'];
  readonly expected: unknown;
  readonly actual: unknown;
};

export class ScenarioExpectationError extends Error {
  readonly report: ScenarioExpectationReport;

  constructor(report: ScenarioExpectationReport) {
    super(
      `Scenario "${report.scenario}" failed at step "${String(report.step)}": expected ${JSON.stringify(report.expected)} but received ${JSON.stringify(report.actual)}`,
    );
    this.name = 'ScenarioExpectationError';
    this.report = report;
  }
}

type Run = {
  readonly id: string;
  readonly participants: readonly RoundParticipantSeat[];
  readonly position: (now: string) => RoundPosition;
  readonly execute: (input: {
    readonly command: RoundCommand;
    readonly actorId: string | null;
    readonly now: string;
  }) => void;
  readonly completePanel: (input: RoundPanelCompletion) => void;
  readonly tick: (now: string) => void;
  readonly activate: (now: string) => void;
  readonly opened: () => readonly string[];
  readonly nowMs: () => number;
  readonly advanceTo: (atMs: number) => void;
  readonly facts: () => ScenarioFacts;
};

/** One deterministic run: fixed ids, a movable clock, the real runtime. */
function startRun(scenario: DebateScenario): Run {
  const { rules, seats } = resolveFormat(scenario.given.format ?? 'foundation');
  const ids: IdGenerator = fixedIds(scenario.given.ids);
  const id = ids.next();
  const actorIds = seats.map(() => ids.next());
  const participants = seats.map((seat, index): RoundParticipantSeat => ({
    id: ids.next(),
    actorId: actorIds[index]!,
    kind: 'human',
    seat,
  }));
  const runtime = createRoundRuntime({
    round: {
      id,
      status: 'opening',
      currentStage: null,
      botInterjections: false,
      // Web governs throughout: no outage holds the Round (ADR 0968).
      control: { governedUntil: null, lapses: [], confirmedUntil: null },
      startedAt: null,
      completedAt: null,
      outcome: null,
    },
    rules,
    participants,
    checkpoint: emptyRuntimeCheckpointFor(rules),
    segments: [],
    nextSegmentId: () => ids.next(),
  });
  const opened: string[] = [];
  let segments: HydratedSegment[] = [];
  let atMs = 0;
  const collect = (
    writes: Pick<RoundProjection, 'segmentInserts' | 'segmentCloses'>,
  ) => {
    for (const insert of writes.segmentInserts)
      opened.push(insert.rulesSegmentKey);
    segments.push(
      ...writes.segmentInserts.map((insert) => ({
        ...insert,
        endedAt: null,
        returnedMs: 0,
      })),
    );
    segments = segments.map((segment) => ({
      ...segment,
      endedAt:
        writes.segmentCloses.find((close) => close.id === segment.id)
          ?.endedAt ?? segment.endedAt,
    }));
  };
  return {
    id,
    participants,
    position: (now) => runtime.position(now),
    execute: (input) => collect(runtime.execute(input)),
    completePanel: (input) => collect(runtime.completePanel(input)),
    tick: (now) => collect(runtime.tick(now)),
    activate: (now) => collect(runtime.activate({ at: now, now })),
    opened: () => opened,
    nowMs: () => atMs,
    advanceTo: (target) => {
      atMs = target;
    },
    facts: () => ({ rules, participants, segments, nowMs: atMs }),
  };
}

export function runScenario(scenario: DebateScenario): ScenarioObservation {
  if (scenario.unsupported !== undefined)
    throw new Error(
      `Scenario "${scenario.name}" is unsupported: ${scenario.unsupported}`,
    );
  const run = startRun(scenario);
  const apply = (
    action: Exclude<ScenarioAction, { readonly type: 'expect-rejection' }>,
  ) => {
    if (action.type === 'start-round') {
      run.activate(new Date(run.nowMs()).toISOString());
      return;
    }
    if (action.type === 'tick') {
      run.advanceTo(action.atMs);
      run.tick(new Date(action.atMs).toISOString());
      return;
    }
    if (action.type === 'ballots') {
      // As the ballot operation: every judge's ruling, then one panel decision.
      const [first, ...rest] = run.participants
        .filter(({ seat }) => isJudgeSeat(seat))
        .map(({ id }) => id);
      const now = new Date(run.nowMs()).toISOString();
      const ballot = daisyBallotFor(run.facts().rules.outcome);
      if (ballot === null)
        throw new Error(
          `Scenario "${scenario.name}" judges an unjudged format`,
        );
      run.completePanel({
        now,
        judging: { ballot, panel: panelRuleFor(ballot) },
        ballots: action.rulings.map(({ judge, winner }) => ({
          judgeParticipantId: seatOf(run, judge).id,
          winner,
        })),
        completeness: 'complete',
        panel: {
          humanWindow:
            first === undefined
              ? null
              : {
                  deadlineAt: new Date(run.nowMs() + 1).toISOString(),
                  seatIds: [first, ...rest],
                },
          aiSeats: [],
        },
      });
      return;
    }
    const actor =
      action.actor === null ? null : seatOf(run, action.actor).actorId;
    run.execute({
      command: action.command,
      actorId: actor,
      now: new Date(run.nowMs()).toISOString(),
    });
  };
  scenario.when.forEach((action) => {
    if (action.type === 'expect-rejection') {
      const before = JSON.stringify(run.opened());
      let error: unknown;
      try {
        apply(action.operation);
      } catch (caught) {
        error = caught;
      }
      if (
        error === undefined ||
        invariantId(error) !== action.invariantId ||
        JSON.stringify(run.opened()) !== before
      )
        throw new Error(
          `Scenario "${scenario.name}" expected atomic rejection with invariant "${action.invariantId}"`,
        );
    } else apply(action);
  });
  scenario.verify?.(run.facts());
  return assertScenario(scenario, run);
}

/** The seat in seat order; the acting participant is 1-based. */
function seatOf(run: Run, seat: number): RoundParticipantSeat {
  const found = run.participants[seat - 1];
  if (found === undefined)
    throw new Error(`Scenario seat ${seat} is not configured`);
  return found;
}

function assertScenario(
  scenario: DebateScenario,
  run: Run,
): ScenarioObservation {
  const expected = scenario.expect;
  const position = run.position(new Date(run.nowMs()).toISOString());
  const actual: ScenarioObservation = {
    id: run.id,
    status: position.status,
    stage: position.stage,
    outcome: position.outcome,
    opened: run.opened(),
  };
  const step = (['id', 'status', 'stage', 'outcome', 'opened'] as const).find(
    (candidate) =>
      JSON.stringify(expected[candidate]) !== JSON.stringify(actual[candidate]),
  );
  if (step !== undefined)
    throw new ScenarioExpectationError({
      type: 'scenario-expectation-failed',
      scenario: scenario.name,
      step,
      expected: expected[step],
      actual: actual[step],
    });
  return actual;
}

async function loadScenario(name: string): Promise<DebateScenario> {
  if (!/^[a-z0-9-]+$/.test(name))
    throw new Error(
      'Scenario names may contain only lowercase letters, numbers, and hyphens',
    );
  const module = await import(`../scenarios/${name}.ts`);
  return module.default as DebateScenario;
}

if (import.meta.main) {
  const name = Bun.argv[2];
  if (!name) throw new Error('Usage: bun scenario <name>');
  try {
    const scenario = await loadScenario(name);
    if (scenario.unsupported !== undefined) {
      console.log(`Scenario boundary documented: ${name}`);
    } else {
      runScenario(scenario);
      console.log(`Scenario passed: ${name}`);
    }
  } catch (error) {
    console.error(
      error instanceof ScenarioExpectationError
        ? JSON.stringify(error.report)
        : error instanceof Error
          ? error.message
          : error,
    );
    process.exitCode = 1;
  }
}
