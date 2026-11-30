import { pollWork, repeatEvery } from '@daisy/worker';
import { hostWaits } from '@daisy/worker/host';
import { readCaptureSummary } from './capture-summary';
import { systemId } from '@daisy/clock';
import { readMediaWorkerConfig, type MediaWorkerConfig } from '@daisy/config';
import { createMediaWorkerDatabase } from '@daisy/db/media-worker';
import { errorCodeOf } from '@daisy/errors';
import { createLogger } from '@daisy/logger';
import { createCaptureSupervisor } from './supervisor';
import { describeCaptureExit } from './capture-exit';
import { capturePendingBytes } from './capture-memory';
import { createFloorGuard } from './floor-guard-run';
import { deadlineSignal } from '@daisy/clock';
import { createMediaWorkerAuthentication } from '@daisy/media/internal';
import { createFloorGuardClient } from '@daisy/media/guard-client';
import { createRoomGuard } from '@daisy/media/room-guard';
import {
  FLOOR_GUARD_CALL_MS,
  FLOOR_GUARD_EVERY_MS,
} from '@daisy/protocol/floor-guard';

/**
 * Capture discovery's pace: 200 ms between passes while they launch capture
 * processes or a media wake arrives, backing off to 1 s when idle, the
 * fixed scan it replaces (ISSUE-1590).
 */
const CAPTURE_DISCOVERY_BACKOFF = { busyMs: 200, idleMaxMs: 1000 };

/** A cause a log field admits: the error's class name, never its message. */
const errorClassOf = (error: unknown) =>
  error instanceof Error && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(error.name)
    ? error.name
    : 'unknown';

/** The worker's logger, stamped with the release from validated config (ISSUE-554). */
export const createWorkerLogger = (
  config: Pick<MediaWorkerConfig, 'APP_VERSION' | 'GIT_COMMIT'>,
  destination?: { write: (text: string) => void },
) =>
  createLogger({
    service: 'media-worker',
    appVersion: config.APP_VERSION,
    gitCommit: config.GIT_COMMIT,
    ...(destination ? { destination } : {}),
  });

/**
 * The capture worker. Each session runs in its own capture process
 * (`captureEntry`) so native SDK stdout/stderr, PCM and text never reach this
 * process or shared logs. start.ts is the deployment edge; an e2e composition
 * passes its own capture entry over the same session runner.
 */
export async function startMediaWorker(input: {
  readonly env: Record<string, string | undefined>;
  readonly captureEntry: string;
}) {
  let logger = createLogger({ service: 'media-worker' });
  const refuse = (cause: string): never => {
    logger.log('server.shutdown', { cause }, 'Capture worker refused to start');
    return process.exit(1);
  };
  const config = ((): MediaWorkerConfig => {
    try {
      return readMediaWorkerConfig(input.env);
    } catch {
      return refuse('configuration');
    }
  })();
  logger = createWorkerLogger(config);
  const database = createMediaWorkerDatabase({
    url: config.MEDIA_WORKER_DATABASE_URL,
  });
  try {
    if ((await database.privilegeProblems()).length > 0) refuse('privilege');
  } catch {
    refuse('database');
  }
  const supervisor = createCaptureSupervisor({
    maxSessions: config.MEDIA_WORKER_MAX_SESSIONS,
    // The wait after an exit; detection and reconnection are not bounded here.
    retryMs: { initial: 1000, max: 8000 },
    heldMs: 30000,
    nowMs: performance.now,
    nextWorkerId: () => systemId.next(),
    discover: database.discoverCaptureSessions,
    failed: (status) =>
      logger.log(
        'media.capture.failed',
        { status, ...describeCaptureExit(status) },
        'Capture process failed',
      ),
    launch: (scope) => {
      const child = Bun.spawn(
        [
          process.execPath,
          input.captureEntry,
          scope.roundId,
          scope.sessionId,
          scope.workerId,
        ],
        {
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
          ipc: (message) => {
            const summary = readCaptureSummary(message);
            if (summary)
              logger.log(
                'media.capture.session_ended',
                { sessionId: scope.sessionId, ...summary },
                'Capture session ended',
              );
          },
          env: {
            PUBLIC_APP_URL: config.PUBLIC_APP_URL,
            MEDIA_WORKER_SECRET: config.MEDIA_WORKER_SECRET,
            OPENROUTER_API_KEY: config.OPENROUTER_API_KEY,
            CAPTURE_PENDING_BYTES: String(
              capturePendingBytes(config.MEDIA_WORKER_MAX_SESSIONS),
            ),
          },
        },
      );
      return {
        exited: child.exited,
        stop: () => {
          child.kill('SIGTERM');
          const exited = new AbortController();
          void child.exited.finally(() => exited.abort());
          void hostWaits.sleep(20000, exited.signal).then(() => {
            if (!exited.signal.aborted) child.kill('SIGKILL');
          });
        },
      };
    },
  });
  const discoveryFailed = (error: unknown) =>
    logger.log(
      'media.discovery.failed',
      { errorCode: errorCodeOf(error, 'INFRASTRUCTURE') },
      'Capture session discovery failed',
    );
  // A Round's first speaker is heard only once a capture process joins, so a
  // new media session wakes discovery at once instead of waiting out the scan
  // (ISSUE-1590, ADR 0154). The scan still runs, backing off to once a second
  // when idle, which bounds how late a lost wake leaves a session.
  const mediaWakes = new Set<() => void>();
  const scanning = pollWork({
    waits: hostWaits,
    backoff: CAPTURE_DISCOVERY_BACKOFF,
    pass: () => supervisor.tick(),
    failed: discoveryFailed,
    wake: {
      subscribe: (listener) => {
        mediaWakes.add(listener);
        return () => mediaWakes.delete(listener);
      },
    },
  });
  let stopping: Promise<void> | undefined;
  // database.close() ends this LISTEN at shutdown. Without it, discovery
  // still runs at its 1 s idle pace.
  void database
    .listenMediaWakes({
      onWake: () => {
        for (const wake of mediaWakes) wake();
      },
    })
    .catch((error: unknown) => {
      // A shutdown that closes the database mid-dial is no wake outage.
      if (stopping) return;
      logger.log(
        'worker.wake.unavailable',
        { operation: 'media.discovery', cause: errorClassOf(error) },
        'Capture wakes unavailable; discovery polls at its idle cap',
      );
    });
  // The floor guard (LAUNCH-7.3, ADR 0943): when web's floor governance
  // lapses, it closes every open microphone. It needs nothing from web then.
  const guardClient = createFloorGuardClient({
    url: config.PUBLIC_APP_URL,
    guardId: systemId.next(),
    authentication: createMediaWorkerAuthentication({
      secret: config.MEDIA_WORKER_SECRET,
      now: Date.now,
    }),
    fetch,
    deadlineSignal: () => deadlineSignal(hostWaits, FLOOR_GUARD_CALL_MS).signal,
  });
  const floorGuard = createFloorGuard({
    read: database.readFloorGuard,
    credential: (request, signal) => guardClient.credential(request, signal),
    roomGuard: (credential) =>
      createRoomGuard({ ...credential, callMs: FLOOR_GUARD_CALL_MS }),
    waits: hostWaits,
    logger,
  });
  const guarding = repeatEvery({
    waits: hostWaits,
    everyMs: FLOOR_GUARD_EVERY_MS,
    runOnStart: true,
    run: () => floorGuard.tick(),
    // A pass logs its own failures (media.floor.pass_failed) and never throws.
    failed: () => {},
  });
  logger.log('server.ready', {}, 'Capture worker ready');
  const stop = () => {
    stopping ??= (async () => {
      await scanning.stop();
      await guarding.stop();
      await floorGuard.settled();
      await supervisor.stop();
      await database.close();
      logger.log('server.shutdown', {}, 'Capture worker stopped');
    })();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
