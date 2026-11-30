import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_OUTAGE_BOUND_MS,
} from '@daisy/protocol/floor-guard';
import { roundIncidentPolicy } from '@daisy/protocol/round-incident-policy';
import { maxUnheardShare } from '@daisy/protocol/capture-judging-limit';
import { CAPTURE_LEASE_MS } from '@daisy/protocol/capture-timing';

/**
 * The owner's staging failure drills (LAUNCH-8.6, LAUNCH-8.8e,
 * docs/operations/failure-drills.md): one component's only machine stopped,
 * held down, started again; or, for Redis, every key lost. Pure: the targets,
 * the only fly commands a drill may run, and what to watch. The owner runs it
 * on their own fly login; no agent and no workflow runs it.
 */
export const machineComponents = [
  'database',
  'web',
  'realtime',
  'media-worker',
] as const;
export type MachineComponent = (typeof machineComponents)[number];
export const drillComponents = [...machineComponents, 'redis'] as const;
export type DrillComponent = (typeof drillComponents)[number];

/** How long a component stays down when no hold is given: inside the recovery bound. */
export const DEFAULT_HOLD_MS = 30_000;
/** The longest hold a drill accepts. */
const MAX_HOLD_MS = 300_000;

type Target = {
  /** The staging Fly app, and the only one this component's drill touches. */
  readonly app: string;
  /**
   * Where readiness is read from outside: what answers only once the component
   * is back. Null for a worker with no public service: its machine started is
   * all the drill can see, and the checklist says what to watch in its logs.
   */
  readonly ready: string | null;
  /** Fly's proxy starts the machine again on the next request (`auto_start_machines`). */
  readonly startsOnRequest: boolean;
  /**
   * About how long after its start web governs again: Postgres boots and web
   * reconnects (about 20 s), or web boots and renews (readiness p95 9.28 s,
   * deploy-staging "Always-on behavior"). Zero for realtime, which governs nothing.
   */
  readonly backAfterStartMs: number;
};

const webReady = 'https://daisy-debate-staging.fly.dev/api/health/ready';

export const drillTargets: Readonly<Record<MachineComponent, Target>> = {
  // Web's readiness answers only while Postgres does, so it reads the database's return.
  database: {
    app: 'daisy-debate-staging-db',
    ready: webReady,
    startsOnRequest: false,
    backAfterStartMs: 20_000,
  },
  web: {
    app: 'daisy-debate-staging',
    ready: webReady,
    startsOnRequest: true,
    backAfterStartMs: 10_000,
  },
  realtime: {
    app: 'daisy-debate-staging-realtime',
    ready: 'https://daisy-debate-staging-realtime.fly.dev/health/ready',
    startsOnRequest: true,
    backAfterStartMs: 0,
  },
  // The capture worker (and its floor guard): no service, so nothing starts it but the drill.
  'media-worker': {
    app: 'daisy-debate-staging-media-worker',
    ready: null,
    startsOnRequest: false,
    backAfterStartMs: 0,
  },
};

/**
 * Staging's Redis is Upstash (deploy-staging.md): no Fly machine to stop, and
 * the only flyctl verbs that change it reset its password, a secret, or
 * destroy it. So its drill is the loss of every key, which the owner causes in
 * the Upstash console, and the drill watches web stay ready meanwhile. Redis
 * unreachable or stalled is proven in CI only (LAUNCH-8.8d).
 */
export const redisDrill = {
  database: 'daisy-debate-staging-redis',
  org: 'daisy-debate',
  ready: webReady,
  /** How long after the flush web's readiness is watched, each second. */
  watchMs: 60_000,
} as const;

export type MachineDrill = {
  readonly component: MachineComponent;
  readonly holdMs: number;
};
export type Drill = MachineDrill | { readonly component: 'redis' };

const usage =
  'bun drill:staging <database|web|realtime|media-worker> [--hold <seconds>] | bun drill:staging redis (docs/operations/failure-drills.md)';

/** The drill the owner asked for, or why it is refused. */
export function parseDrill(
  argv: readonly string[],
):
  | { readonly ok: true; readonly drill: Drill }
  | { readonly ok: false; readonly message: string } {
  const [component, ...rest] = argv;
  if (component === 'redis')
    return rest.length === 0
      ? { ok: true, drill: { component } }
      : { ok: false, message: usage };
  if (!machineComponents.includes(component as MachineComponent))
    return { ok: false, message: usage };
  if (rest.length === 0)
    return {
      ok: true,
      drill: {
        component: component as MachineComponent,
        holdMs: DEFAULT_HOLD_MS,
      },
    };
  const [flag, value, ...extra] = rest;
  const seconds = Number(value);
  if (
    flag !== '--hold' ||
    extra.length > 0 ||
    !/^\d+$/.test(value ?? '') ||
    seconds < 1 ||
    seconds * 1_000 > MAX_HOLD_MS
  )
    return { ok: false, message: usage };
  return {
    ok: true,
    drill: {
      component: component as MachineComponent,
      holdMs: seconds * 1_000,
    },
  };
}

/** The only fly commands a drill runs: list, stop with SIGKILL, and start, on its own app. */
export type FlyStep =
  | { readonly kind: 'list' }
  | { readonly kind: 'kill'; readonly machine: string }
  | { readonly kind: 'start'; readonly machine: string };

const machineId = /^[0-9a-f]{6,32}$/;

export function flyCommand(
  drill: MachineDrill,
  step: FlyStep,
): readonly string[] {
  const { app } = drillTargets[drill.component];
  switch (step.kind) {
    case 'list':
      return ['fly', 'machines', 'list', '-a', app, '--json'];
    case 'kill':
    case 'start': {
      if (!machineId.test(step.machine))
        throw new Error('Refused: not a Fly machine id');
      return step.kind === 'kill'
        ? [
            'fly',
            'machine',
            'stop',
            step.machine,
            '-a',
            app,
            '--signal',
            'SIGKILL',
          ]
        : ['fly', 'machine', 'start', step.machine, '-a', app];
    }
  }
}

/** The one started machine a single-machine app runs, or why the drill will not touch it. */
export function onlyMachine(
  listed: unknown,
):
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly message: string } {
  if (!Array.isArray(listed))
    return { ok: false, message: 'fly machines list did not answer a list' };
  const started = listed.filter(
    (machine): machine is { id: string; state: string } =>
      typeof machine === 'object' &&
      machine !== null &&
      typeof (machine as { id?: unknown }).id === 'string' &&
      (machine as { state?: unknown }).state === 'started',
  );
  if (started.length !== 1)
    return {
      ok: false,
      message: `Refused: the drill expects exactly one started machine, and found ${started.length}. It is for single-machine staging; take any other shape to the point guard.`,
    };
  return { ok: true, id: started[0]!.id };
}

/** Whether the drilled machine is running again (Fly's proxy may have started it on a request). */
export function machineStarted(listed: unknown, id: string): boolean {
  return (
    Array.isArray(listed) &&
    listed.some(
      (machine) =>
        typeof machine === 'object' &&
        machine !== null &&
        (machine as { id?: unknown }).id === id &&
        (machine as { state?: unknown }).state === 'started',
    )
  );
}

/** How far either side of the bound a boot's spread leaves the outcome open. */
const OUTCOME_MARGIN_MS = 10_000;

/**
 * What a database or web drill should do to the live Round. The lapse begins
 * about 5 s after the stop, and governance returns once the component is back
 * after its start, so the hold lasts about hold + boot − lapse. Within the
 * margin of the bound either outcome is right, and the owner records which.
 */
export function drillOutcome(drill: {
  readonly component: 'database' | 'web';
  readonly holdMs: number;
}): 'resumes' | 'ends' | 'either' {
  const heldMs =
    drill.holdMs +
    drillTargets[drill.component].backAfterStartMs -
    FLOOR_GOVERNANCE_LAPSE_MS;
  const bound = roundIncidentPolicy.recoveryBoundMs;
  if (heldMs >= bound + OUTCOME_MARGIN_MS) return 'ends';
  return heldMs <= bound - OUTCOME_MARGIN_MS ? 'resumes' : 'either';
}

const s = (ms: number) => `${Math.round(ms / 1_000)} s`;

/** The held Round's lines for a database or web drill (ADR 0968). */
function heldLines(drill: {
  readonly component: 'database' | 'web';
  readonly holdMs: number;
}): readonly string[] {
  const lapse = s(FLOOR_GOVERNANCE_LAPSE_MS);
  const bound = roundIncidentPolicy.recoveryBoundMs;
  const countdown = s(roundIncidentPolicy.resumeCountdownMs);
  const outcome = {
    ends: `This hold leaves web ungoverned past the ${s(bound)} recovery bound: once web governs again the Round ENDS as the platform's (abandoned, refunded, no rating). Expect it.`,
    resumes: `Once web governs again: a ${countdown} countdown, then the same speech resumes with the lost time returned (its clock jumps back up).`,
    either: `This hold puts web's return near the ${s(bound)} recovery bound: the Round either resumes after a ${countdown} countdown or ENDS as the platform's, by whether web governed again within ${s(bound)} of the lapse. Both are right; record which, with the lapse and return instants from the logs.`,
  }[drillOutcome(drill)];
  return [
    `Within ${s(FLOOR_OUTAGE_BOUND_MS)}: the speaker's microphone (and every camera) is closed by the floor guard.`,
    `The Round's clock stops at the lapse, ${lapse} after web last renewed: the speech must not run on.`,
    outcome,
    'No seat is ruled absent and nobody forfeits.',
    'Logs: round.incident.opened (and an operator alert in Sentry); then round.media.floor_resumed.',
  ];
}

const live =
  'Have a two-account Round live, mid-speech, on beta.daisydebate.com.';

/** What the owner watches during the drill, and the times the product promises. */
export function drillChecklist(drill: Drill): readonly string[] {
  switch (drill.component) {
    case 'database':
      return [
        live,
        'Both pages show "Reconnecting to the round" within about 5 s; LiveKit audio stays connected.',
        ...heldLines(drill),
        `Web's readiness fails while Postgres is stopped and returns within about 20 s of the start, ${s(drill.holdMs)} after the stop.`,
      ];
    case 'web':
      return [
        live,
        'Both pages show "Reconnecting to the round"; LiveKit audio stays connected until the guard closes it.',
        ...heldLines(drill),
        `Fly's proxy may start web again on the next request before ${s(drill.holdMs)}; readiness then passes within about 10 s of the start.`,
      ];
    case 'realtime':
      return [
        live,
        'The Round is untouched: no hold, no notice, the clock runs, microphones stay as they were.',
        'Pages keep current by reading the Round every 5 s while the socket is down.',
        "Fly's proxy may start realtime again on the next socket attempt.",
        'After realtime is ready, each page reconnects within 30 s (jittered backoff) and re-reads the Round.',
        'No seat is ruled absent: attendance excuses the span as realtime_stale.',
      ];
    case 'media-worker':
      return [
        `${live} An AI-judged Round shows the ruling rule at its end.`,
        'The Round is untouched: no hold, no notice, the clock runs, and both members still hear each other.',
        `The speaker's transcript stops at the kill. A started worker takes the session over once the dead one's lease runs out (${s(CAPTURE_LEASE_MS)} after its last renewal); until then the speech is not captured.`,
        `At the Round's end, speech lost in that span is the platform's: over ${Math.round(maxUnheardShare * 100)}% of the Round's speech, the Round ends as the platform's (completed, no result, no rating, refunded; the receipt says Daisy lost too much of the transcript); within it, the AI judge rules with the gaps stated.`,
        'No seat is ruled absent and nobody forfeits.',
        'The floor guard runs in this worker: web still governs the floor, so do not drill web at the same time.',
        "Logs: server.ready from the started worker, then the taken-over session's media.capture events. Recording and broadcast are separate apps, untouched.",
      ];
    case 'redis':
      return [
        live,
        `At the prompt, empty staging's Redis: \`fly redis dashboard ${redisDrill.org}\`, open ${redisDrill.database}, run FLUSHDB in its CLI, then press Enter here.`,
        'The Round is untouched: no hold, no notice, the clock runs; both pages keep reading the Round and checking in.',
        `Web stays ready throughout: the drill reads its readiness each second for ${s(redisDrill.watchMs)} after the flush.`,
        "Rebuilt by their writers: capture's heard reports within 10 s, presence on each page's next heartbeat, rate-limit windows at once (empty), a realtime ticket on the next connect, audience counts from zero.",
        'No seat is ruled absent, nobody forfeits, and no round.incident.opened is logged.',
        'Not drilled here: Redis unreachable or stalled. Upstash cannot be stopped without changing a secret; CI proves both (apps/web/e2e/service-outage.e2e.ts).',
      ];
  }
}
