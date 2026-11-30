import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  compareControl,
  deadlineCell,
  floorLatency,
  percentile,
  summarizeServerLog,
  summaryRow,
} from './report';

setupRitewayBun();

test('percentiles are nearest rank on the samples themselves', () => {
  const samples = Array.from({ length: 100 }, (_, at) => at + 1);
  assert({
    given: 'the numbers 1 to 100',
    should: 'read p50, p95 and p99 as those ranks',
    actual: [50, 95, 99].map((rank) => percentile(samples, rank)),
    expected: [50, 95, 99],
  });
  assert({
    given: 'no samples',
    should: 'report nothing rather than a number',
    actual: percentile([], 50),
    expected: null,
  });
});

test('a cell under its deadline floor says so', () => {
  const cell = deadlineCell({
    n: 2,
    profile: 'held',
    required: 500,
    samplesMs: [100, 200, 300],
    missed: 1,
    live: { max: 2, minWhileMeasuring: 2 },
  });
  assert({
    given: 'three deadlines and one that never showed a grant',
    should: 'report them, invalid, with no claim of a full cell',
    actual: cell,
    expected: {
      n: 2,
      profile: 'held',
      deadlines: 3,
      missed: 1,
      required: 500,
      valid: false,
      p50Ms: 200,
      p95Ms: 300,
      p99Ms: 300,
      maxMs: 300,
      liveAtOnce: { required: 2, max: 2, minWhileMeasuring: 2 },
    },
  });
  assert({
    given: 'enough deadlines but one missed',
    should: 'stay invalid, since the max would hide it',
    actual: deadlineCell({
      n: 2,
      profile: 'held',
      required: 3,
      samplesMs: [100, 200, 300],
      missed: 1,
      live: { max: 2, minWhileMeasuring: 2 },
    }).valid,
    expected: false,
  });
  assert({
    given: 'every deadline met while fewer than N Rounds were live at once',
    should: 'be invalid: the cell did not measure N',
    actual: deadlineCell({
      n: 50,
      profile: 'live',
      required: 3,
      samplesMs: [100, 200, 300],
      missed: 0,
      live: { max: 7, minWhileMeasuring: 5 },
    }).valid,
    expected: false,
  });
  assert({
    given: 'N reached once but not held while measuring',
    should: 'be invalid: N was not sustained',
    actual: deadlineCell({
      n: 50,
      profile: 'live',
      required: 3,
      samplesMs: [100, 200, 300],
      missed: 0,
      live: { max: 50, minWhileMeasuring: 49 },
    }).valid,
    expected: false,
  });
  assert({
    given: 'N held for the whole measured window and every deadline met',
    should: 'be valid',
    actual: deadlineCell({
      n: 50,
      profile: 'live',
      required: 3,
      samplesMs: [100, 200, 300],
      missed: 0,
      live: { max: 50, minWhileMeasuring: 50 },
    }).valid,
    expected: true,
  });
});

/** A window wide enough for every fixture. */
const ALL = { fromMs: 0, toMs: Number.MAX_SAFE_INTEGER };
const moved = (mover: string, dueAtMs: number, appliedAtMs: number) => ({
  event: 'round.media.floor_moved',
  mover,
  dueAtMs,
  appliedAtMs,
});

test('floor_moved latency is applied minus due, by mover, against the budgets', () => {
  const commands = Array.from({ length: 100 }, (_, at) =>
    moved('command', 1_000, 1_000 + (at + 1) * 4),
  );
  const instants = Array.from({ length: 20 }, (_, at) =>
    moved('instant', 2_000, 2_000 + (at + 1) * 10),
  );
  const latency = floorLatency(
    [...commands, ...instants, moved('tick', 3_000, 3_500)],
    ALL,
  );
  assert({
    given: 'command moves 4–400 ms late, instant moves 10–200 ms, one tick',
    should: 'give nearest-rank p50/p95/p99, max and sample counts per mover',
    actual: latency.byMover,
    expected: {
      command: { samples: 100, p50Ms: 200, p95Ms: 380, p99Ms: 396, maxMs: 400 },
      instant: { samples: 20, p50Ms: 100, p95Ms: 190, p99Ms: 200, maxMs: 200 },
      tick: { samples: 1, p50Ms: 500, p95Ms: 500, p99Ms: 500, maxMs: 500 },
      browser: {
        samples: 0,
        p50Ms: null,
        p95Ms: null,
        p99Ms: null,
        maxMs: null,
      },
      capture: {
        samples: 0,
        p50Ms: null,
        p95Ms: null,
        p99Ms: null,
        maxMs: null,
      },
      guard: {
        samples: 0,
        p50Ms: null,
        p95Ms: null,
        p99Ms: null,
        maxMs: null,
      },
    },
  });
  assert({
    given: 'those moves',
    should: 'judge the press by command and the instant by instant (FAST-7)',
    actual: latency.budgets,
    expected: {
      press: {
        mover: 'command',
        samples: 100,
        p95Ms: 380,
        p99Ms: 396,
        p95BudgetMs: 400,
        p99BudgetMs: 800,
        within: true,
      },
      due: {
        mover: 'instant',
        samples: 20,
        p95Ms: 190,
        p99Ms: 200,
        p95BudgetMs: 250,
        p99BudgetMs: 600,
        within: true,
      },
    },
  });
  assert({
    given: 'an instant p99 over its budget',
    should: 'not be within, though p95 is',
    actual: floorLatency(
      [
        ...Array.from({ length: 98 }, () => moved('instant', 0, 100)),
        moved('instant', 0, 700),
        moved('instant', 0, 700),
      ],
      ALL,
    ).budgets.due.within,
    expected: false,
  });
  assert({
    given: 'no command moves at all',
    should: 'not claim the press budget',
    actual: floorLatency(instants, ALL).budgets.press.within,
    expected: false,
  });
});

test('a cell that never started measuring counts no floor move', () => {
  assert({
    given: 'moves in the log but no measured window',
    should: 'count none of them, rather than the ramp and the drain',
    actual: floorLatency([moved('command', 0, 100)], null).byMover.command
      .samples,
    expected: 0,
  });
});

test('floor_moved latency counts only the measured window', () => {
  const latency = floorLatency(
    [
      moved('command', 100, 900),
      moved('command', 1_000, 1_100),
      moved('command', 1_900, 2_000),
      moved('command', 2_500, 3_000),
      { event: 'round.media.floor_moved', mover: 'command' },
    ],
    { fromMs: 1_000, toMs: 2_000 },
  );
  assert({
    given:
      'moves applied before, inside and after the window, and one malformed',
    should: 'count the two applied inside it and say how many it left out',
    actual: {
      command: latency.byMover.command,
      outside: latency.outsideWindow,
    },
    expected: {
      command: { samples: 2, p50Ms: 100, p95Ms: 100, p99Ms: 100, maxMs: 100 },
      outside: 2,
    },
  });
});

test('a server log gives refusals, cost per floor change and lane use', () => {
  const window = { fromMs: 0, toMs: 1_000 };
  const lines = [
    {
      event: 'db.capacity.refused',
      operation: 'media.capture',
      cause: 'competitive.saturated',
    },
    {
      event: 'db.capacity.refused',
      operation: 'media.capture',
      cause: 'competitive.saturated',
    },
    {
      event: 'round.media.floor_moved',
      mover: 'tick',
      dueAtMs: 10,
      appliedAtMs: 60,
    },
    {
      event: 'round.media.floor_moved',
      mover: 'browser',
      dueAtMs: 10,
      appliedAtMs: 30,
    },
    {
      event: 'round.media.pass',
      mover: 'tick',
      time: 40,
      durationMs: 100,
      vendorCalls: 3,
      vendorMs: 40,
      vendorCallsOutsidePasses: 1,
    },
    {
      event: 'round.media.pass',
      mover: 'tick',
      time: 70,
      durationMs: 300,
      vendorCalls: 2,
      vendorMs: 40,
      vendorCallsOutsidePasses: 0,
    },
    // The ramp's: before the window, so in neither the ratios nor the latency.
    {
      event: 'round.media.floor_moved',
      mover: 'command',
      dueAtMs: 4_000,
      appliedAtMs: 5_000,
    },
    {
      event: 'round.media.pass',
      mover: 'command',
      time: 5_000,
      durationMs: 900,
      vendorCalls: 9,
      vendorMs: 900,
      vendorCallsOutsidePasses: 9,
    },
    {
      event: 'db.lane.window',
      lane: 'competitive',
      connections: 10,
      samples: 20,
      activeSum: 40,
      activeMax: 8,
      waitingSum: 10,
      waitingMax: 3,
    },
    {
      event: 'db.lane.hold',
      lane: 'competitive',
      operation: 'readMediaSession',
      holds: 10,
      durationMs: 500,
      maxMs: 90,
      p95Ms: 80,
    },
    { event: 'http.request.completed' },
  ];
  const summary = summarizeServerLog(lines, window);
  assert({
    given: 'one window of server events, and floor work outside it',
    should: 'report each measure, labelling the bound on hold p95',
    actual: summary,
    expected: {
      refusals: [
        {
          lane: 'competitive',
          reason: 'saturated',
          operation: 'media.capture',
          count: 2,
        },
      ],
      floorMoved: floorLatency(lines, window),
      passes: 2,
      passesPerFloorChange: 1,
      vendorCallsPerFloorChange: 3,
      vendorShareOfPassTime: 0.2,
      lanes: [
        {
          lane: 'competitive',
          connections: 10,
          activeMean: 2,
          activeMax: 8,
          waitingMean: 0.5,
          waitingMax: 3,
        },
      ],
      holds: [
        {
          lane: 'competitive',
          operation: 'readMediaSession',
          holds: 10,
          totalMs: 500,
          worstWindowP95Ms: 80,
          maxMs: 90,
        },
      ],
    },
  });
});

test('a control Round agrees only within the stated bound', () => {
  assert({
    given: 'driver and browser p95 within the bound',
    should: 'agree and state the gap',
    actual: compareControl({
      driverMs: [300, 400, 500],
      browserMs: [350, 450, 700],
      boundMs: 250,
    }),
    expected: {
      browserDeadlines: 3,
      browserP50Ms: 450,
      browserP95Ms: 700,
      driverP50Ms: 400,
      driverP95Ms: 500,
      p50GapMs: 50,
      p95GapMs: 200,
      boundMs: 250,
      agrees: true,
    },
  });
  assert({
    given: 'a browser Round with no deadlines',
    should: 'not agree',
    actual: compareControl({ driverMs: [300], browserMs: [], boundMs: 250 })
      .agrees,
    expected: false,
  });
});

test('a run reads as one summary row', () => {
  const latency = (
    samples: number,
    p50Ms: number,
    p95Ms: number,
    p99Ms: number,
  ) => ({
    samples,
    p50Ms,
    p95Ms,
    p99Ms,
    maxMs: p99Ms,
  });
  assert({
    given: 'a report with its cell, server figures and host',
    should: 'state N held, both budgets by mover, misses, refusals and load',
    actual: summaryRow({
      cell: {
        n: 50,
        valid: true,
        missed: 0,
        deadlines: 500,
        p50Ms: 120,
        p95Ms: 210,
        p99Ms: 300,
        liveAtOnce: { required: 50, max: 50, minWhileMeasuring: 50 },
      },
      roundFailures: [],
      server: {
        refusals: [{ count: 2 }, { count: 1 }],
        floorMoved: {
          byMover: {
            command: latency(900, 180, 320, 450),
            instant: latency(480, 90, 160, 240),
          },
          budgets: { press: { within: true }, due: { within: false } },
        },
      },
      system: {
        host: { cpus: 4, memoryGb: 16, load1mMean: 3.25, load1mMax: 5.5 },
      },
    }),
    expected:
      '| 50 | 50 / 50 | yes | 180 / 320 / 450 (900) within | 90 / 160 / 240 (480) over | 120 / 210 / 300 (500) | 0 | 0 | 3 | 4 CPU, 16 GB; load 3.3 mean, 5.5 max |',
  });
});

test('a listed cell with no report, or a budget with no samples, says so', () => {
  assert({
    given: 'a run that exited before writing its report',
    should: 'still have its row, naming the exit',
    actual: summaryRow({ n: 10, noReport: { exit: 1 } }),
    expected: '| 10 | no report (exit 1) | no | – | – | – | – | – | – | – |',
  });
  const none = {
    samples: 0,
    p50Ms: null,
    p95Ms: null,
    p99Ms: null,
    maxMs: null,
  };
  assert({
    given: 'a budget whose mover had no samples',
    should: 'read no samples, not over',
    actual: summaryRow({
      cell: {
        n: 2,
        valid: false,
        missed: 0,
        deadlines: 0,
        p50Ms: null,
        p95Ms: null,
        p99Ms: null,
        liveAtOnce: { required: 2, max: 2, minWhileMeasuring: 2 },
      },
      roundFailures: [],
      server: {
        refusals: [],
        floorMoved: {
          byMover: { command: none, instant: none },
          budgets: { press: { within: false }, due: { within: false } },
        },
      },
      system: {
        host: { cpus: 4, memoryGb: 16, load1mMean: null, load1mMax: null },
      },
    }).includes('– / – / – (0) no samples'),
    expected: true,
  });
});
