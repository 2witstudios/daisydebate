import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  DEFAULT_HOLD_MS,
  drillChecklist,
  drillOutcome,
  drillTargets,
  flyCommand,
  machineStarted,
  onlyMachine,
  machineComponents,
  parseDrill,
  redisDrill,
} from './staging-drill-plan';
setupRitewayBun();

test('the owner names one component and, at most, a hold (LAUNCH-8.6)', () => {
  assert({
    given: 'a component alone',
    should: 'drill it with the default hold, inside the recovery bound',
    actual: parseDrill(['web']),
    expected: {
      ok: true,
      drill: { component: 'web', holdMs: DEFAULT_HOLD_MS },
    },
  });
  assert({
    given: 'a hold in seconds',
    should: 'hold that long',
    actual: parseDrill(['database', '--hold', '95']),
    expected: { ok: true, drill: { component: 'database', holdMs: 95_000 } },
  });
  assert({
    given: 'the media worker with a hold, and Redis alone (LAUNCH-8.8e)',
    should: 'drill the worker like any machine, and Redis with no hold',
    actual: [
      parseDrill(['media-worker', '--hold', '45']),
      parseDrill(['redis']),
    ],
    expected: [
      { ok: true, drill: { component: 'media-worker', holdMs: 45_000 } },
      { ok: true, drill: { component: 'redis' } },
    ],
  });
  assert({
    given:
      'Redis with a hold, LiveKit, no component, a hold past five minutes, a fraction, or a stray flag',
    should: 'refuse each one',
    actual: [
      ['redis', '--hold', '30'],
      ['livekit'],
      [],
      ['web', '--hold', '301'],
      ['web', '--hold', '1.5'],
      ['web', '--hold', '30', '--yes'],
    ].map((argv) => parseDrill(argv).ok),
    expected: [false, false, false, false, false, false],
  });
});

test('a drill runs only list, stop with SIGKILL and start, on its own staging app', () => {
  const machine = '148e272a65d389';
  const commands = machineComponents.flatMap((component) => {
    const drill = { component, holdMs: DEFAULT_HOLD_MS };
    return [
      flyCommand(drill, { kind: 'list' }),
      flyCommand(drill, { kind: 'kill', machine }),
      flyCommand(drill, { kind: 'start', machine }),
    ];
  });
  const apps = commands.map((command) => command[command.indexOf('-a') + 1]);
  const verbs = new Set(
    commands.map((command) => command.slice(1, 3).join(' ')),
  );
  assert({
    given: 'every component’s drill',
    should: 'name only staging apps, and only the three verbs',
    actual: {
      staging: apps.every((app) => app!.startsWith('daisy-debate-staging')),
      verbs: [...verbs].sort(),
      kill: flyCommand(
        { component: 'database', holdMs: 1_000 },
        { kind: 'kill', machine },
      ),
    },
    expected: {
      staging: true,
      verbs: ['machine start', 'machine stop', 'machines list'],
      kill: [
        'fly',
        'machine',
        'stop',
        machine,
        '-a',
        'daisy-debate-staging-db',
        '--signal',
        'SIGKILL',
      ],
    },
  });
  assert({
    given: 'a machine id carrying anything but hex',
    should: 'refuse to build the command',
    actual: (() => {
      try {
        flyCommand(
          { component: 'web', holdMs: 1_000 },
          { kind: 'kill', machine: 'abc --app other' },
        );
        return 'built';
      } catch {
        return 'refused';
      }
    })(),
    expected: 'refused',
  });
});

test('a drill takes the one started machine, and only when there is exactly one', () => {
  assert({
    given: 'one started machine and one stopped',
    should: 'take the started one',
    actual: onlyMachine([
      { id: 'aaaaaa01', state: 'stopped' },
      { id: 'bbbbbb02', state: 'started' },
    ]),
    expected: { ok: true, id: 'bbbbbb02' },
  });
  assert({
    given: 'two started machines, or none',
    should: 'refuse: the drill is for single-machine staging',
    actual: [
      onlyMachine([
        { id: 'aaaaaa01', state: 'started' },
        { id: 'bbbbbb02', state: 'started' },
      ]).ok,
      onlyMachine([]).ok,
      onlyMachine({}).ok,
    ],
    expected: [false, false, false],
  });
  assert({
    given: 'the listing after the hold',
    should: 'say whether Fly’s proxy already started the machine',
    actual: [
      machineStarted([{ id: 'bbbbbb02', state: 'started' }], 'bbbbbb02'),
      machineStarted([{ id: 'bbbbbb02', state: 'stopped' }], 'bbbbbb02'),
    ],
    expected: [true, false],
  });
});

test('the checklist states the promise and the bound for each drill', () => {
  const line = (component: 'database' | 'web' | 'realtime', holdMs: number) =>
    drillChecklist({ component, holdMs }).join('\n');
  assert({
    given:
      'a database or web hold well inside the bound, one well past it, and realtime',
    should:
      'promise a countdown and the time returned, warn that the Round ends, and promise realtime leaves the Round untouched',
    actual: [
      line('database', 30_000).includes('the same speech resumes'),
      line('web', 120_000).includes('the Round ENDS'),
      line('realtime', 30_000).includes('The Round is untouched'),
      drillTargets.database.ready === drillTargets.web.ready,
    ],
    expected: [true, true, true, true],
  });
  // Held ≈ hold + boot (database 20 s, web 10 s) − 5 s lapse, against 90 s ± 10 s.
  const outcome = (component: 'database' | 'web', holdS: number) =>
    drillOutcome({ component, holdMs: holdS * 1_000 });
  assert({
    given:
      'database holds of 65, 66, 84, 85 s and web holds of 75, 76, 94, 95 s (review: a hold of 80 s mispredicted)',
    should:
      'predict a resume up to 80 s held, either outcome inside 10 s of the bound, and the end from 100 s held',
    actual: [
      outcome('database', 65),
      outcome('database', 66),
      outcome('database', 84),
      outcome('database', 85),
      outcome('web', 75),
      outcome('web', 76),
      outcome('web', 94),
      outcome('web', 95),
    ],
    expected: [
      'resumes',
      'either',
      'either',
      'ends',
      'resumes',
      'either',
      'either',
      'ends',
    ],
  });
});

test('the media worker and Redis drills state their promise (LAUNCH-8.8e)', () => {
  const worker = drillChecklist({
    component: 'media-worker',
    holdMs: 30_000,
  }).join('\n');
  const redis = drillChecklist({ component: 'redis' }).join('\n');
  assert({
    given: 'the capture worker killed, and Redis emptied, mid-speech',
    should:
      'promise the Round untouched in both, the lease and the platform rule for the transcript, and web ready throughout',
    actual: [
      worker.includes('The Round is untouched'),
      worker.includes('15 s after its last renewal'),
      worker.includes('over 5% of the Round'),
      drillTargets['media-worker'].ready,
      redis.includes('The Round is untouched'),
      redis.includes('FLUSHDB'),
      redis.includes('Web stays ready throughout'),
      redisDrill.ready === drillTargets.web.ready,
    ],
    expected: [true, true, true, null, true, true, true, true],
  });
});
