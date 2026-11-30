/** Nearest rank, so every figure printed is a deadline that really happened. */
export const percentile = (samples: readonly number[], rank: number) => {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((rank / 100) * sorted.length) - 1)]!;
};

/**
 * One cell. It is valid only when it measured what it names: every deadline it
 * needed, none missed, and N Rounds live at once for the whole measured window
 * (FAST-9), not merely N started.
 */
export const deadlineCell = (input: {
  readonly n: number;
  readonly profile: string;
  readonly required: number;
  readonly samplesMs: readonly number[];
  readonly missed: number;
  readonly live: {
    readonly max: number;
    readonly minWhileMeasuring: number | null;
  };
}) => ({
  n: input.n,
  profile: input.profile,
  deadlines: input.samplesMs.length,
  missed: input.missed,
  required: input.required,
  valid:
    input.samplesMs.length >= input.required &&
    input.missed === 0 &&
    (input.live.minWhileMeasuring ?? 0) >= input.n,
  p50Ms: percentile(input.samplesMs, 50),
  p95Ms: percentile(input.samplesMs, 95),
  p99Ms: percentile(input.samplesMs, 99),
  maxMs: input.samplesMs.length ? Math.max(...input.samplesMs) : null,
  liveAtOnce: { required: input.n, ...input.live },
});

type LogLine = Readonly<Record<string, unknown>> & { readonly event?: unknown };
const number = (line: LogLine, field: string) => {
  const value = line[field];
  return typeof value === 'number' ? value : 0;
};
const text = (line: LogLine, field: string) => String(line[field] ?? 'unknown');
const total = (lines: readonly LogLine[], field: string) =>
  lines.reduce((sum, line) => sum + number(line, field), 0);
const worst = (lines: readonly LogLine[], field: string) =>
  Math.max(0, ...lines.map((line) => number(line, field)));
const grouped = (lines: readonly LogLine[], key: (line: LogLine) => string) => {
  const groups = new Map<string, LogLine[]>();
  for (const line of lines)
    groups.set(key(line), [...(groups.get(key(line)) ?? []), line]);
  return [...groups.values()];
};
const perChange = (value: number, moves: number) =>
  moves === 0 ? null : value / moves;

/** FAST-7's budgets, read from the server's own floor_moved lines. */
const FLOOR_BUDGETS = {
  /** A press: the commit that moved the floor to LiveKit's permission. */
  press: { mover: 'command', p95BudgetMs: 400, p99BudgetMs: 800 },
  /** A clock instant: when the floor was due to LiveKit's permission. */
  due: { mover: 'instant', p95BudgetMs: 250, p99BudgetMs: 600 },
} as const;
/** Every mover the server's floor telemetry names (`FloorMover`). */
const MOVERS = [
  'command',
  'instant',
  'tick',
  'browser',
  'capture',
  'guard',
] as const;

const latencyOf = (samplesMs: readonly number[]) => ({
  samples: samplesMs.length,
  p50Ms: percentile(samplesMs, 50),
  p95Ms: percentile(samplesMs, 95),
  p99Ms: percentile(samplesMs, 99),
  maxMs: samplesMs.length ? Math.max(...samplesMs) : null,
});

/**
 * The driver's measured window, on the wall clock the server stamps its lines
 * with: one host's clock on the Launch composition. Null when measuring never
 * started, and then nothing counts.
 */
type Window = { readonly fromMs: number; readonly toMs: number } | null;
const within = (window: Window, atMs: unknown) =>
  window !== null &&
  typeof atMs === 'number' &&
  atMs >= window.fromMs &&
  atMs <= window.toMs;

/**
 * Server floor_moved latency, applied minus due, by mover (FAST-9). Only moves
 * applied inside `window` count, so a ramp's or a drain's moves, made while
 * fewer than N Rounds were live, never enter the cell.
 */
export const floorLatency = (lines: readonly LogLine[], window: Window) => {
  const moves = lines.flatMap((line) =>
    line.event === 'round.media.floor_moved' &&
    typeof line.dueAtMs === 'number' &&
    typeof line.appliedAtMs === 'number'
      ? [
          {
            mover: text(line, 'mover'),
            dueAtMs: line.dueAtMs,
            appliedAtMs: line.appliedAtMs,
          },
        ]
      : [],
  );
  const inside = moves.filter(({ appliedAtMs }) => within(window, appliedAtMs));
  const byMover = Object.fromEntries(
    MOVERS.map((mover) => [
      mover,
      latencyOf(
        inside
          .filter((move) => move.mover === mover)
          .map((move) => move.appliedAtMs - move.dueAtMs),
      ),
    ]),
  ) as Record<(typeof MOVERS)[number], ReturnType<typeof latencyOf>>;
  const verdict = (
    budget: (typeof FLOOR_BUDGETS)[keyof typeof FLOOR_BUDGETS],
  ) => {
    const { samples, p95Ms, p99Ms } = byMover[budget.mover];
    return {
      mover: budget.mover,
      samples,
      p95Ms,
      p99Ms,
      p95BudgetMs: budget.p95BudgetMs,
      p99BudgetMs: budget.p99BudgetMs,
      within:
        p95Ms !== null &&
        p99Ms !== null &&
        p95Ms <= budget.p95BudgetMs &&
        p99Ms <= budget.p99BudgetMs,
    };
  };
  return {
    byMover,
    budgets: {
      press: verdict(FLOOR_BUDGETS.press),
      due: verdict(FLOOR_BUDGETS.due),
    },
    outsideWindow: moves.length - inside.length,
  };
};

/** The server's own account of a run, from the events FLOOR-2 and ADR 0088 log. */
export const summarizeServerLog = (
  lines: readonly LogLine[],
  window: Window,
) => {
  const named = (event: string) => lines.filter((line) => line.event === event);
  // Floor work is the window's, so its ratios and latency are one population;
  // refusals, lanes and holds are the whole run's, ramp included.
  const moves = named('round.media.floor_moved').filter((line) =>
    within(window, line.appliedAtMs),
  );
  const passes = named('round.media.pass').filter((line) =>
    within(window, line.time),
  );
  const passMs = total(passes, 'durationMs');
  return {
    refusals: grouped(
      named('db.capacity.refused'),
      (line) => `${text(line, 'cause')} ${text(line, 'operation')}`,
    ).map((group) => ({
      // `cause` is `<lane>.<reason>`, as capacityRefusalFields writes it.
      lane: text(group[0]!, 'cause').split('.')[0]!,
      reason: text(group[0]!, 'cause').split('.')[1] ?? 'unknown',
      operation: text(group[0]!, 'operation'),
      count: group.length,
    })),
    floorMoved: floorLatency(lines, window),
    passes: passes.length,
    passesPerFloorChange: perChange(passes.length, moves.length),
    vendorCallsPerFloorChange: perChange(
      total(passes, 'vendorCalls') + total(passes, 'vendorCallsOutsidePasses'),
      moves.length,
    ),
    vendorShareOfPassTime:
      passMs === 0 ? null : total(passes, 'vendorMs') / passMs,
    lanes: grouped(named('db.lane.window'), (line) => text(line, 'lane')).map(
      (group) => ({
        lane: text(group[0]!, 'lane'),
        connections: number(group[0]!, 'connections'),
        activeMean: total(group, 'activeSum') / total(group, 'samples'),
        activeMax: worst(group, 'activeMax'),
        waitingMean: total(group, 'waitingSum') / total(group, 'samples'),
        waitingMax: worst(group, 'waitingMax'),
      }),
    ),
    holds: grouped(
      named('db.lane.hold'),
      (line) => `${text(line, 'lane')} ${text(line, 'operation')}`,
    )
      .map((group) => ({
        lane: text(group[0]!, 'lane'),
        operation: text(group[0]!, 'operation'),
        holds: total(group, 'holds'),
        totalMs: total(group, 'durationMs'),
        /** The worst five-second window's bucket bound, not a whole-run p95. */
        worstWindowP95Ms: worst(group, 'p95Ms'),
        maxMs: worst(group, 'maxMs'),
      }))
      .sort((a, b) => b.totalMs - a.totalMs),
  };
};

/** Whether the browserless Round moves its floor as a real browser's does. */
export const compareControl = (input: {
  readonly driverMs: readonly number[];
  readonly browserMs: readonly number[];
  readonly boundMs: number;
}) => {
  const driverP50Ms = percentile(input.driverMs, 50);
  const driverP95Ms = percentile(input.driverMs, 95);
  const browserP50Ms = percentile(input.browserMs, 50);
  const browserP95Ms = percentile(input.browserMs, 95);
  const gap = (a: number | null, b: number | null) =>
    a === null || b === null ? null : Math.abs(a - b);
  const p50GapMs = gap(browserP50Ms, driverP50Ms);
  const p95GapMs = gap(browserP95Ms, driverP95Ms);
  return {
    browserDeadlines: input.browserMs.length,
    browserP50Ms,
    browserP95Ms,
    driverP50Ms,
    driverP95Ms,
    p50GapMs,
    p95GapMs,
    boundMs: input.boundMs,
    agrees:
      p50GapMs !== null &&
      p95GapMs !== null &&
      p50GapMs <= input.boundMs &&
      p95GapMs <= input.boundMs,
  };
};

type Figures = {
  readonly samples: number;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly p99Ms: number | null;
};
const figures = (f: Figures | undefined) =>
  f
    ? `${f.p50Ms ?? '–'} / ${f.p95Ms ?? '–'} / ${f.p99Ms ?? '–'} (${f.samples})`
    : '–';

/** The heading `summaryRow` fills, in a job's step summary or a PR body. */
export const SUMMARY_HEADING = [
  '| N | live max / min while measuring | valid | press (command) p50 / p95 / p99 ms (samples) | due (instant) p50 / p95 / p99 ms (samples) | driver deadline p50 / p95 / p99 ms (samples) | missed | Round failures | lane refusals | host |',
  '| - | - | - | - | - | - | - | - | - | - |',
].join('\n');

/** A listed cell whose run exited before writing its report. */
type NoReport = {
  readonly n: number;
  readonly noReport: { readonly exit: number };
};

/** One driver report as one Markdown row (FAST-9); a missing one says so. */
export const summaryRow = (
  report: NoReport | Parameters<typeof reportRow>[0],
) =>
  'noReport' in report
    ? `| ${[
        report.n,
        `no report (exit ${report.noReport.exit})`,
        'no',
        ...Array.from({ length: 7 }, () => '–'),
      ].join(' | ')} |`
    : reportRow(report);

const reportRow = (report: {
  readonly cell: Omit<Figures, 'samples'> & {
    readonly n: number;
    readonly valid: boolean;
    readonly missed: number;
    readonly deadlines: number;
    readonly liveAtOnce: {
      readonly required: number;
      readonly max: number;
      readonly minWhileMeasuring: number | null;
    };
  };
  readonly roundFailures: readonly string[];
  readonly server:
    | string
    | {
        readonly refusals: readonly { readonly count: number }[];
        readonly floorMoved: {
          readonly byMover: Readonly<Record<string, Figures>>;
          readonly budgets: {
            readonly press: { readonly within: boolean };
            readonly due: { readonly within: boolean };
          };
        };
      };
  readonly system: {
    readonly host: {
      readonly cpus: number;
      readonly memoryGb: number;
      readonly load1mMean: number | null;
      readonly load1mMax: number | null;
    };
  };
}) => {
  const { cell, server, system } = report;
  const moved = typeof server === 'string' ? null : server.floorMoved;
  const verdict = (
    figure: Figures | undefined,
    inBudget: boolean | undefined,
  ) =>
    inBudget === undefined || !figure
      ? ''
      : figure.samples === 0
        ? ' no samples'
        : inBudget
          ? ' within'
          : ' over';
  const load = (value: number | null) =>
    value === null ? '–' : value.toFixed(1);
  return `| ${[
    cell.n,
    `${cell.liveAtOnce.max} / ${cell.liveAtOnce.minWhileMeasuring ?? '–'}`,
    cell.valid ? 'yes' : 'no',
    `${figures(moved?.byMover.command)}${verdict(moved?.byMover.command, moved?.budgets.press.within)}`,
    `${figures(moved?.byMover.instant)}${verdict(moved?.byMover.instant, moved?.budgets.due.within)}`,
    figures({ ...cell, samples: cell.deadlines }),
    cell.missed,
    report.roundFailures.length,
    typeof server === 'string'
      ? '–'
      : server.refusals.reduce((sum, refusal) => sum + refusal.count, 0),
    `${system.host.cpus} CPU, ${system.host.memoryGb} GB; load ${load(system.host.load1mMean)} mean, ${load(system.host.load1mMax)} max`,
  ].join(' | ')} |`;
};
