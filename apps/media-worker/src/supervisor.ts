import type { LoopPass } from '@daisy/worker';

type Session = { readonly roundId: string; readonly sessionId: string };
/**
 * A capture process's exit status when the server definitely closed its
 * session (a terminal Round): the session is finished and never relaunched.
 */
export const CAPTURE_FINISHED_EXIT = 3;
type Scope = Session & { readonly workerId: string };
type Process = { readonly exited: Promise<number>; readonly stop: () => void };

/** The most recent ids a discovery query leaves out, which bounds its size. */
const MAX_EXCLUDED_SESSIONS = 256;

/**
 * One capture process per discovered session, up to capacity. Discovery is
 * advisory; the process itself claims the lease through the signed web path.
 * A fresh worker id per launch means a relaunch takes an expired lease over
 * at a new epoch rather than reusing a crashed process's authority.
 */
export function createCaptureSupervisor(input: {
  readonly maxSessions: number;
  readonly retryMs: { readonly initial: number; readonly max: number };
  /** A process that ran this long was working: its failure starts the pace again. */
  readonly heldMs: number;
  readonly nowMs: () => number;
  readonly nextWorkerId: () => string;
  /** `excluded` sessions must not count toward `limit`: the query leaves them out. */
  readonly discover: (
    limit: number,
    excluded: readonly string[],
  ) => Promise<readonly Session[]>;
  readonly launch: (scope: Scope) => Process;
  readonly failed: (status: number) => void;
}) {
  const running = new Map<string, Process & { readonly launchedAt: number }>();
  const backoff = new Map<string, { failures: number; retryAt: number }>();
  // Sessions the server definitely closed: never relaunched. Bounded, oldest first.
  const finished = new Set<string>();
  let stopped = false;
  // stop() can land while a tick awaits discovery, so it is read fresh.
  const stoppedNow = () => stopped;
  const exited = (sessionId: string, status: number) => {
    const launchedAt = running.get(sessionId)?.launchedAt ?? input.nowMs();
    running.delete(sessionId);
    if (status === CAPTURE_FINISHED_EXIT) {
      backoff.delete(sessionId);
      const oldest = finished.values().next();
      if (finished.size >= 4096 && !oldest.done) finished.delete(oldest.value);
      finished.add(sessionId);
      return;
    }
    if (status === 0) {
      backoff.delete(sessionId);
      return;
    }
    input.failed(status);
    const held = input.nowMs() - launchedAt >= input.heldMs;
    const failures = (held ? 0 : (backoff.get(sessionId)?.failures ?? 0)) + 1;
    backoff.delete(sessionId);
    // Bounded: the oldest retry record goes first.
    const oldest = backoff.keys().next();
    if (backoff.size >= 1024 && !oldest.done) backoff.delete(oldest.value);
    backoff.set(sessionId, {
      failures,
      retryAt:
        input.nowMs() +
        Math.min(
          input.retryMs.max,
          input.retryMs.initial * 2 ** (failures - 1),
        ),
    });
  };
  return {
    /** One discovery pass: `worked` when it launched a capture process. */
    async tick(): Promise<LoopPass> {
      const capacity = input.maxSessions - running.size;
      if (stopped || capacity <= 0) return 'idle';
      const found = await input.discover(
        Math.min(64, capacity),
        [
          ...finished,
          ...running.keys(),
          ...[...backoff]
            .filter(([, retry]) => input.nowMs() < retry.retryAt)
            .map(([sessionId]) => sessionId),
        ].slice(-MAX_EXCLUDED_SESSIONS),
      );
      const now = input.nowMs();
      let launched: LoopPass = 'idle';
      for (const session of found) {
        if (stoppedNow() || running.size >= input.maxSessions) return launched;
        const retry = backoff.get(session.sessionId);
        if (
          running.has(session.sessionId) ||
          finished.has(session.sessionId) ||
          (retry && now < retry.retryAt)
        )
          continue;
        const process = input.launch({
          ...session,
          workerId: input.nextWorkerId(),
        });
        running.set(session.sessionId, { ...process, launchedAt: now });
        void process.exited.then(
          (status) => exited(session.sessionId, status),
          () => exited(session.sessionId, 1),
        );
        launched = 'worked';
      }
      return launched;
    },
    async stop() {
      stopped = true;
      const draining = [...running.values()];
      for (const process of draining) process.stop();
      await Promise.allSettled(draining.map((process) => process.exited));
    },
  };
}
