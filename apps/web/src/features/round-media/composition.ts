import { defineComposition } from '../../server/composition';
import { memberHttpBoundary } from '../auth/member-boundary';
import { createRoundMediaHandlers } from './handlers';
import { captureAdmissionPolicy } from '../media-capture/capture-policy';
import { nowMs, type Waits } from '@daisy/clock';
import { repeatEvery, type RepeatWorker } from '@daisy/worker';
import { createRoundStartGate } from '../round-start-gate/gate';
import { captureRule } from '@daisy/debate-engine';
import {
  createAdmissionPriority,
  MEDIA_ADMISSION_HINT_TIMEOUT_MS,
} from './admission-priority';
import { heldKey, type App } from '../../server/app';
import { createAppError } from '@daisy/errors';
import { mediaEndpointsOf } from '@daisy/config';
import { createMediaNodes } from '@daisy/media';
import {
  noopErrorReporter,
  withTimeout,
  type ErrorReporter,
} from '@daisy/observability';
import { createRoundIncidentObserver } from '../round-incidents/observe';
import { createMediaWorkerTokenBroker } from './worker-token';
import { createFloorGuardBroker } from './floor-guard-credential';
import { createFloorGuardHandlers } from './floor-guard-handlers';
import {
  createFloorGovernance,
  type FloorGovernance,
} from './floor-governance';
import { createMediaWorkerAuthentication } from '@daisy/media/internal';
import { mediaRuntime } from './projection';
import type { MediaOperationInput } from './operation-context';
import { observeFloor } from './floor-telemetry';
import { createFloorFollower } from './floor-follower';
import { mediaConfigured } from '../round-runtime/worker-policy';
import { createRoundMediaOperations } from './operations';
import { MEDIA_RECOVERY_HEARTBEAT_MS } from './recovery-due';
import { CAPTURE_STT_LAG_MS } from '@daisy/protocol/capture-timing';
import { FLOOR_GOVERNANCE_RENEW_MS } from '@daisy/protocol/floor-guard';

/** How soon a dead node stops being offered to a new join. */
const MEDIA_NODE_PROBE_MS = 1_000;

type RoundMediaStop = { readonly stop: () => Promise<void> };

/** What an app's round media shutdown stops: its runtime's probe and its floor followers. */
const RUNTIMES = heldKey<Set<RoundMediaStop>>('round-media/runtimes');
const composedFor = (app: App) =>
  app.held(RUNTIMES, () => new Set<RoundMediaStop>());
/**
 * This process's floor governance (LAUNCH-7.1): renewed by its round-media
 * work, read by every pass and admission before they open publishing, and
 * vouched to the floor guard.
 */
const GOVERNANCE = heldKey<FloorGovernance>('round-media/floor-governance');
export const floorGovernanceOf = (app: App) =>
  app.held(GOVERNANCE, () =>
    createFloorGovernance({
      waits: app.waits,
      // Its own deadline, so one stuck renewal never holds back the next.
      renew: (lapseMs) =>
        withTimeout(
          app.waits,
          app.database.floorGovernance.renewFloorGovernance(lapseMs),
          FLOOR_GOVERNANCE_RENEW_MS,
        ),
    }),
  );

/** Whether the app's round media was stopped: a runtime composed after starts no probe. */
const STOPPED = heldKey<{ stopped: boolean }>('round-media/stopped');
const stoppedFor = (app: App) => app.held(STOPPED, () => ({ stopped: false }));

/**
 * Stops the node probe of the app's round media runtime and waits for the
 * floor passes its followers started; the process's shutdown awaits it. A
 * runtime composed for the app afterwards starts no probe.
 */
export const stopRoundMedia = async (app: App): Promise<void> => {
  stoppedFor(app).stopped = true;
  await Promise.all([...composedFor(app)].map((runtime) => runtime.stop()));
};

/**
 * Optional configuration stays inert until a real media operation is
 * requested. Its node probe, once started, runs on `waits` until `stop`
 * (or `stopRoundMedia` for its app). Composed once per app (`roundMediaOf`).
 */
function createRoundMediaRuntime(
  app: App,
  waits: Waits,
  reporter: ErrorReporter = noopErrorReporter,
) {
  /** The node probe: not started, running, or stopped for good. */
  let probe: RepeatWorker | 'stopped' | null = stoppedFor(app).stopped
    ? 'stopped'
    : null;
  let runtime: {
    operations: ReturnType<typeof createRoundMediaOperations>;
    workerTokens: ReturnType<typeof createMediaWorkerTokenBroker>;
    floorGuard: ReturnType<typeof createFloorGuardBroker>;
  } | null = null;
  const get = () => {
    if (runtime) return runtime;
    const {
      LIVEKIT_URL: url,
      LIVEKIT_PUBLIC_URL: publicUrl,
      LIVEKIT_API_KEY: apiKey,
      LIVEKIT_API_SECRET: apiSecret,
    } = app.config;
    if (!url || !publicUrl || !apiKey || !apiSecret)
      throw createAppError('INFRASTRUCTURE');
    const apiUrls = mediaEndpointsOf(url);
    const publicUrls = mediaEndpointsOf(publicUrl);
    if (publicUrls.some((entry) => new URL(entry).protocol !== 'wss:'))
      throw createAppError('INFRASTRUCTURE');
    const nodes = createMediaNodes({
      nodes: apiUrls.map((entry, index) => ({
        url: entry,
        publicUrl: publicUrls[index]!,
      })),
      apiKey,
      apiSecret,
      fetch,
      waits,
      healthChanged: (nodeIndex, healthy) =>
        app.logger.log(
          'round.media.node_health',
          { nodeIndex, cause: healthy ? 'up' : 'down' },
          'A media node changed health',
        ),
    });
    // One node has nowhere to fail over to, so it pays for no probe. The runtime lives
    // as long as the process; its owner stops the probe at shutdown, and a
    // runtime first composed after that starts none.
    if (nodes.size > 1 && probe !== 'stopped')
      probe = repeatEvery({
        waits,
        everyMs: MEDIA_NODE_PROBE_MS,
        runOnStart: true,
        run: () => nodes.probe(),
        // A probe settles every node's fault as down; only a throwing health
        // log rejects it, and the next run logs again.
        failed: () => {},
      });
    const resources: MediaOperationInput = {
      priority: createAdmissionPriority({
        deadline: (work) =>
          withTimeout(waits, work, MEDIA_ADMISSION_HINT_TIMEOUT_MS),
        hint: (...args) => app.redis.mediaAdmissionHint(...args),
        logger: app.logger,
      }),
      store: app.database.mediaSessions,
      media: nodes,
      urlsFor: nodes.urlsFor,
      readCaptureHeard: app.redis.readCaptureHeard,
      nextId: () => app.ids.next(),
      reporter,
      logger: app.logger,
      awaitCapture: createRoundStartGate({
        store: app.database.roundStartGates,
        nextId: () => app.ids.next(),
      }).awaitCapture,
      observeIncident: createRoundIncidentObserver({
        store: app.database.roundIncidents,
        reporter,
        logger: app.logger,
        nextId: () => app.ids.next(),
      }),
      deadline: (work) => withTimeout(waits, work, 2_000),
      wait: () => waits.sleep(25),
      now: () => nowMs(app.clock),
      recoveryHeartbeatMs: MEDIA_RECOVERY_HEARTBEAT_MS,
      governs: floorGovernanceOf(app).governs,
    };
    const floor = observeFloor(resources);
    const passes = createRoundMediaOperations(floor.input);
    const operations: typeof passes = {
      ...passes,
      recoverActiveSessions: (listed) =>
        floor.asMover('tick', () => passes.recoverActiveSessions(listed)),
      holdForCapture: (sessionId, work) =>
        floor.asMover('capture', () => passes.holdForCapture(sessionId, work)),
      // A commit's floor names no instant; a timer's names the one it fired for.
      floorMoved: (roundId, at) =>
        floor.asMover(at === undefined ? 'command' : 'instant', () =>
          passes.floorMoved(roundId, at),
        ),
    };
    // The floor guard closed microphones in a lapse now over (LAUNCH-7.4):
    // ask for that floor off the guard's request, as a commit's is.
    const resumes = createFloorFollower({
      floorMoved: (roundId) =>
        floor.asMover('guard', () => passes.floorMoved(roundId)),
      logger: app.logger,
      stopped: () => stoppedFor(app).stopped,
    });
    composedFor(app).add({ stop: resumes.settled });
    runtime = {
      operations,
      workerTokens: createMediaWorkerTokenBroker({
        sessions: resources.store,
        capture: app.database.createMediaCaptureOperations({
          admission: captureAdmissionPolicy,
          sttLagMs: CAPTURE_STT_LAG_MS,
          captureRule,
          nextId: resources.nextId,
          buildProjection: (context) =>
            mediaRuntime(context, resources.nextId).tick(context.now),
        }),
        media: floor.input.media,
        deferred: (cause, sessionId) =>
          app.logger.log(
            'media.capture.token_deferred',
            { cause, sessionId },
            'Capture token deferred',
          ),
        urlsFor: resources.urlsFor,
        nextId: resources.nextId,
        deadline: resources.deadline,
        hold: operations.holdForCapture,
      }),
      floorGuard: createFloorGuardBroker({
        rooms: app.database.floorGovernance,
        media: nodes,
        deadline: resources.deadline,
        governedForMs: floorGovernanceOf(app).governedForMs,
        resumeFloor: resumes.follow,
      }),
    };
    return runtime;
  };
  const stoppable: RoundMediaStop = {
    /** Ends the node probe, if one started; none starts after. */
    stop: async () => {
      const running = probe;
      probe = 'stopped';
      if (running !== null && running !== 'stopped') await running.stop();
    },
  };
  composedFor(app).add(stoppable);
  return {
    operations: () => get().operations,
    workerTokens: () => get().workerTokens,
    floorGuard: () => get().floorGuard,
    stop: stoppable.stop,
  };
}

const RUNTIME = heldKey<ReturnType<typeof createRoundMediaRuntime>>(
  'round-media/runtime',
);
/**
 * The process's one round media runtime: the media and capture routes, the
 * Round commands that ask it to follow the floor (ADR 0937), and the
 * process's recovery and floor instants all share it. A session therefore has
 * one polling loop in this process, never one per caller racing the others'
 * claims (FAST-11).
 */
export const roundMediaOf = (app: App) =>
  app.held(RUNTIME, () => createRoundMediaRuntime(app, app.waits));

/**
 * What a committed Round command tells media (FAST-1): follow the floor now,
 * off the command's path. A failure is logged here, and the recovery tick
 * still moves that floor. Absent when media is not configured.
 */
export const followFloorOf = (app: App) => {
  if (!mediaConfigured(app.config)) return undefined;
  const media = roundMediaOf(app);
  const follower = createFloorFollower({
    floorMoved: (roundId) => media.operations().floorMoved(roundId),
    logger: app.logger,
    stopped: () => stoppedFor(app).stopped,
  });
  // The app's media shutdown waits for the floor passes commits started.
  composedFor(app).add({ stop: follower.settled });
  return follower.follow;
};

/**
 * The floor guard's signed route (LAUNCH-7.2): inert until media and the
 * worker secret are configured.
 */
export const floorGuardComposition = defineComposition(
  'round-media/floor-guard',
  (app) => {
    let authentication:
      ReturnType<typeof createMediaWorkerAuthentication> | undefined;
    const media = roundMediaOf(app);
    return createFloorGuardHandlers({
      logger: app.logger,
      reporter: app.reporter,
      authentication: () => {
        const secret = app.config.MEDIA_WORKER_SECRET;
        if (!secret) throw createAppError('INFRASTRUCTURE');
        return (authentication ??= createMediaWorkerAuthentication({
          secret,
          now: () => nowMs(app.clock),
        }));
      },
      broker: media.floorGuard,
    });
  },
);

/** round-media: its route files bind here (`processRoute`). */
export const roundMediaComposition = defineComposition('round-media', (app) =>
  createRoundMediaHandlers({
    ...memberHttpBoundary(app),
    // The Round's own budget: entering its media survives a Redis outage (LAUNCH-8.8b).
    limiter: () => app.roundLimiter,
    operations: roundMediaOf(app).operations,
  }),
);
