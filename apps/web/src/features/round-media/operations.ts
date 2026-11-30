import { addMs } from '@daisy/clock';
import { admitsPrincipalAccess } from '@daisy/auth/authorization';
import {
  createAppError,
  isAppError,
  createRefusal,
  rethrow,
} from '@daisy/errors';
import { mediaPhase } from '@daisy/debate-engine';
import {
  roundMediaAdmissionSchema,
  type RoundMediaState,
} from '@daisy/protocol/round-media';
import {
  admissionRevoked,
  mediaEnded,
  mediaRuntime,
  ownSeatRevoked,
  projectMedia,
  seatGrants,
} from './projection';
import { listenIdentity } from './listen-identity';
import { cancelMediaWork } from './cancel-media-work';
import { createMediaReconcileRun } from './reconcile-run';
import { floorDue, recoveryDue, waitingFloors } from './recovery-due';
import { floorInstants, type FloorInstant } from './floor-timers';
import { floorClockFrom } from '@daisy/debate-engine/floor-instants';
import { recoveryFailureFields } from './recovery-failure';
import type {
  Claim,
  Store,
  Principal,
  Scope,
  MediaOperationInput,
} from './operation-context';
/** The locked context the store signs an admission token against. */
type AdmissionContext = Parameters<
  Parameters<Store['issueMediaToken']>[0]['sign']
>[0];
/** A human caller and the participant-access rule its fenced facts must meet (ADR 0075). */
const callerOf = (actorId: string) => ({
  actorId,
  admits: admitsPrincipalAccess,
});
/**
 * How long a browser admission waits to win the session's lease, below the
 * client's 10 s request deadline. It bounds the wait only: a pass won late can
 * outlast that deadline, and its client then retries while the pass finishes.
 */
export const MEDIA_ADMISSION_WAIT_MS = 8_000;
/** Expected backpressure: a retryable 503 that needs no one to look. */
const mediaDeferred = (cause?: unknown) =>
  createRefusal('INFRASTRUCTURE', 'media-deferred', undefined, cause);
export const isMediaDeferred = (error: unknown) =>
  isAppError(error) && error.reason === 'media-deferred';
/**
 * How long a waiter trusts a pass in this runtime to free its lease before
 * asking the store again: a pass that stalls holds its waiters no longer.
 */
const LOCAL_LEASE_RECHECK_MS = 1_000;
/** One read waiting until a pass has served its own version. */
type ServeWaiter = {
  readonly version: number;
  readonly served: ReturnType<typeof Promise.withResolvers<void>>;
};
type AdmissionLimit = {
  readonly untilMs: number;
  /** The client's request: an abandoned admission stops waiting. */
  readonly signal?: AbortSignal;
};
/** Shared production vendor/session consumer. No provider I/O occurs in a database callback. */
export function createRoundMediaOperations(input: MediaOperationInput) {
  const buildProjection: Parameters<
    Store['readMediaSession']
  >[0]['buildProjection'] = (context) =>
    mediaRuntime(context, input.nextId).tick(context.now);
  const snapshot = async (roundId: string, actorId?: string) => {
    const state = await input.store.readMediaSession({
      roundId,
      admits: admitsPrincipalAccess,
      ...(actorId ? { actorId } : {}),
      buildProjection,
    });
    if (!state) throw createAppError('NOT_FOUND');
    return state;
  };
  /** Each pass's release, by its lease owner: the store freed the lease. */
  const releasing = new Map<string, () => void>();
  // The lease is free once the finish commits, before the pass's tail (the
  // incident report): its waiters claim from there.
  const runClaimed = createMediaReconcileRun(
    input,
    buildProjection,
    snapshot,
    ({ owner }) => releasing.get(owner)?.(),
  );
  /** Each session's lease held by a pass in this runtime: settles as it is freed. */
  const leases = new Map<string, Promise<void>>();
  /**
   * Holds `claim`'s lease here from the moment it is won, so a waiter that
   * loses to it waits on it, even before its pass starts (an admission still
   * leaving its priority). The pass's finish, or its end, frees it.
   */
  const holdLease = (claim: Claim) => {
    const { sessionId, owner } = claim.fence;
    const held = releasing.get(owner);
    if (held) return held;
    const lease = Promise.withResolvers<void>();
    // Forgotten before its waiters wake, so a lease still held after the
    // finish (taken by another process, or a failed finish) is polled.
    const release = () => {
      releasing.delete(owner);
      if (leases.get(sessionId) === lease.promise) leases.delete(sessionId);
      lease.resolve();
    };
    releasing.set(owner, release);
    leases.set(sessionId, lease.promise);
    return release;
  };
  const run: typeof runClaimed = (claim, ...rest) => {
    const release = holdLease(claim);
    const pass = runClaimed(claim, ...rest);
    void pass.then(release, release);
    return pass;
  };
  /**
   * After a claim that waited. A lease a pass here holds is awaited until that
   * pass frees it, asking the store nothing meanwhile (FAST-11). The wait still
   * ends at an admission's bound or abort, and at the recheck, so a stalled
   * pass holds no waiter past what a lapsed lease would. A lease held by
   * another process is polled at `input.wait`.
   */
  const waitAfter = async (
    sessionId: string,
    claim: Awaited<ReturnType<Store['claimMediaReconcile']>>,
    limit?: AdmissionLimit,
  ) => {
    const lease =
      claim.kind === 'wait' && claim.reason === 'lease'
        ? leases.get(sessionId)
        : undefined;
    if (!lease) return input.wait();
    const untilMs = Math.min(
      input.now() + LOCAL_LEASE_RECHECK_MS,
      limit?.untilMs ?? Infinity,
    );
    let freed = false;
    // Host waits only: the store is not asked again until one of these ends.
    const bounded = async () => {
      while (!freed && !limit?.signal?.aborted && input.now() < untilMs)
        await input.wait();
    };
    await Promise.race([lease, bounded()]);
    freed = true;
  };
  /** The reads each session's one polling loop is still serving. */
  const polls = new Map<string, Set<ServeWaiter>>();
  /** The Rounds the recovery tick is reconciling here, one pass each at a time. */
  const recovering = new Set<string>();
  const acquire = async (sessionId: string, limit?: AdmissionLimit) => {
    const owner = input.nextId();
    await input.priority(sessionId, 'enter', owner);
    try {
      for (;;) {
        if (limit?.signal?.aborted || (limit && input.now() >= limit.untilMs))
          throw mediaDeferred();
        const claim = await input.store.claimMediaReconcile({
          sessionId,
          owner,
        });
        if (claim.kind === 'claimed') {
          holdLease(claim);
          return claim;
        }
        await waitAfter(sessionId, claim, limit);
        await input.priority(sessionId, 'enter', owner);
      }
    } finally {
      await input.priority(sessionId, 'leave', owner);
    }
  };
  const pollServed = async (sessionId: string, waiters: Set<ServeWaiter>) => {
    try {
      for (;;) {
        if (waiters.size === 0) return;
        const { servedVersion } =
          await input.store.mediaReconcileProgress(sessionId);
        for (const waiter of waiters)
          if (servedVersion >= waiter.version) {
            waiters.delete(waiter);
            waiter.served.resolve();
          }
        if (waiters.size === 0) return;
        if (await input.priority(sessionId, 'waiting')) {
          await input.wait();
          continue;
        }
        const claim = await input.store.claimMediaReconcile({
          sessionId,
          owner: input.nextId(),
        });
        if (claim.kind === 'claimed') await run(claim);
        else await waitAfter(sessionId, claim);
      }
    } catch (error) {
      // Readers get only the deferral, so the tracker must get the fault. A pass
      // that reported its own failure may repeat here; it is one exception.
      input.reporter.capture(error, {
        requestId: input.nextId(),
        route: '/api/rounds/:id/media/reconcile',
        errorCode: 'INFRASTRUCTURE',
      });
      // A pass's failure says nothing about these readers' access: they retry.
      for (const waiter of waiters) waiter.served.reject(mediaDeferred(error));
    } finally {
      // In the same step as the exit, so no later read can join a finished loop.
      polls.delete(sessionId);
    }
  };
  /** One polling loop per session here, however many reads are waiting on it. */
  const serve = async (
    sessionId: string,
    version: number,
    signal?: AbortSignal,
  ) => {
    const waiter: ServeWaiter = {
      version,
      served: Promise.withResolvers<void>(),
    };
    const existing = polls.get(sessionId);
    const waiters = existing ?? new Set<ServeWaiter>();
    waiters.add(waiter);
    if (!existing) {
      polls.set(sessionId, waiters);
      void pollServed(sessionId, waiters);
    }
    try {
      await (signal
        ? cancelMediaWork(signal, () => waiter.served.promise)
        : waiter.served.promise);
    } finally {
      waiters.delete(waiter);
    }
  };
  const answer = async (
    state: Awaited<ReturnType<typeof snapshot>>,
  ): Promise<RoundMediaState> => {
    const exists =
      !mediaEnded(state) &&
      (await input
        .deadline(input.media.exists(state.session.roomName))
        .catch((error: unknown) => {
          throw createAppError('INFRASTRUCTURE', undefined, error);
        }));
    return projectMedia(state, exists, input.nextId);
  };
  const read = async (roundId: string, actorId?: string) =>
    answer(await snapshot(roundId, actorId));
  const reconcile = async (
    roundId: string,
    actorId?: string,
    signal?: AbortSignal,
  ): Promise<RoundMediaState> => {
    // Before the round lock: a read already abandoned should cost nothing.
    if (signal?.aborted) throw mediaDeferred();
    const request = await input.store.requestMediaReconcile({
      roundId,
      ...(actorId ? { caller: callerOf(actorId) } : {}),
    });
    await serve(request.sessionId, request.version, signal);
    const state = await snapshot(roundId, actorId);
    // A pass's vendor write in flight says nothing about this caller's access.
    if (
      actorId &&
      state.unresolved &&
      !mediaEnded(state) &&
      !admissionRevoked(state)
    )
      throw mediaDeferred();
    // The same snapshot, so a write beginning after this check cannot refuse.
    return answer(state);
  };
  /**
   * The floor moved, or is due to at `at`: asks for a pass the minimum interval
   * does not hold back and waits until one has served it. A pass already
   * running holds the lease; the session's one polling loop claims as soon as
   * it is released. An instant the database clock has not reached starts
   * nothing and says how long is left, so no grant is asked for early.
   */
  const floorMoved = async (roundId: string, at?: string) => {
    const request = await input.store.requestMediaFloor({
      roundId,
      ...(at === undefined ? {} : { at }),
    });
    if (request.kind === 'requested')
      await serve(request.sessionId, request.version);
    return request;
  };
  /**
   * `listen` (ISSUE-764) signs the bot seat's own listen-only identity: a
   * hidden identity that subscribes and cannot publish or send data, bound
   * to no seat, so reconciliation never grants it a floor. It is derived
   * from the seat's binding, so a takeover's or a rejoin's listener evicts
   * any earlier connection under it (LiveKit admits one connection per
   * identity). Its claim and live segment are checked under the claim's
   * locks (`verifyBotMediaPrincipal`), and the projected hearing seats
   * (`mediaHearingSeats`, checked in `sign`) decide whether the seat may
   * hear, under this session's reconcile hold. It needs no speaking window:
   * the bot hears most while it does not hold the floor.
   */
  const admit = async (
    roundId: string,
    principal: Principal,
    limit?: AdmissionLimit,
  ) => {
    const hearing = principal.kind === 'bot' && principal.hearing === true;
    const binding =
      principal.kind === 'human'
        ? await input.store.ensureBinding({
            roundId,
            caller: callerOf(principal.actorId),
            buildProjection,
            mediaPhase,
          })
        : await input.store.ensureBotBinding({
            principal,
            buildProjection,
            mediaPhase,
          });
    const sign = async (context: AdmissionContext) => {
      // Post-lock PostgreSQL eligibility, not the earlier unlocked read. Only the
      // caller's own seat is a refusal; another's revocation is a room still rotating.
      const caller = context.participants.find(
        (seat) => seat.id === context.participantId,
      );
      // A missing seat is a revoked one: `ownSeatRevoked` refuses it too.
      if (
        caller === undefined ||
        ownSeatRevoked(context, context.participantId)
      )
        throw createAppError('CONFLICT', 'Round media admission is closed');
      if (admissionRevoked(context)) throw createAppError('INFRASTRUCTURE');
      // A hearing grant rests on the projected hearing seats, the same fact
      // room creation reads: base eligibility, a live claim, a live segment.
      if (hearing && !context.hearing.includes(context.participantId))
        throw createAppError('AUTHORIZATION');
      const grants = seatGrants(context, context.participantId, input.nextId);
      const identity = hearing
        ? listenIdentity(context.binding.identity)
        : context.binding.identity;
      const token = await input.media.joinToken(
        hearing
          ? {
              room: context.binding.roomName,
              identity,
              publish: [],
              subscribe: true,
              hidden: true,
              capture: false,
            }
          : {
              room: context.binding.roomName,
              identity,
              ...grants,
              // Without floor governance a join publishes nothing (ADR 0943);
              // a governing pass opens what the engine grants.
              publish: input.governs() ? [...grants.publish] : [],
              ...(principal.kind === 'bot' ? { subscribe: false } : {}),
            },
      );
      const own = { ...context, caller };
      return {
        ...projectMedia(own, true, input.nextId),
        state: 'ready' as const,
        identity,
        token,
        url:
          principal.kind === 'bot'
            ? input.urlsFor(context.binding.roomName).workerUrl
            : input.urlsFor(context.binding.roomName).publicUrl,
        expiresAt: addMs(context.now, 60_000),
        sessionId: context.session.id,
        roomName: context.binding.roomName,
      };
    };
    let claim = await acquire(binding.sessionId, limit);
    const held: { issued?: Awaited<ReturnType<typeof sign>> } = {};
    // The token is issued while this reconcile still holds the session, so a
    // concurrent reconcile (recovery, another caller) is never live in
    // between to refuse it (ISSUE-534).
    const issue = async () => {
      const state = await snapshot(roundId);
      if (
        admissionRevoked(state) ||
        state.session.unsafeAt ||
        state.unresolved ||
        !(await input.deadline(input.media.exists(state.session.roomName)))
      )
        throw createAppError('INFRASTRUCTURE');
      held.issued = await input.store.issueMediaToken({
        mediaPhase,
        roundId,
        principal,
        admits: admitsPrincipalAccess,
        reconcileOwner: claim.fence.owner,
        buildProjection,
        sign,
      });
    };
    let refusal = await run(claim, principal, issue);
    // Rotation releases the old claim. Reacquire the new room before creating
    // or signing; an unresolved cleanup never earns a retry.
    if (
      !held.issued &&
      (await snapshot(roundId)).session.roomName !== claim.roomName
    ) {
      claim = await acquire(binding.sessionId, limit);
      refusal = await run(claim, principal, issue);
    }
    if (held.issued) return held.issued;
    return rethrow(await notIssued(roundId, principal, refusal));
  };
  /**
   * Why the reconcile never reached the issue: a human caller revoked
   * meanwhile is refused as such (read as that caller); otherwise the
   * admission's own refusal the reconcile met; otherwise a race or a
   * cleanup, which is infrastructure and retried.
   */
  const notIssued = async (
    roundId: string,
    principal: Principal,
    refusal: unknown,
  ) => {
    const after = await snapshot(
      roundId,
      principal.kind === 'human' ? principal.actorId : undefined,
    );
    if (after.caller && ownSeatRevoked(after, after.caller.id))
      return createAppError('CONFLICT', 'Round media admission is closed');
    return refusal ?? createAppError('INFRASTRUCTURE');
  };
  /**
   * Runs `work` while this caller's own reconcile holds the session, so a
   * concurrent reconcile (recovery, a browser) is never live in between to
   * refuse it (ISSUE-551). It never creates a missing room. `null` when the
   * reconcile refused or cleaned up and never reached `work`.
   */
  const holdForCapture = async <T>(
    sessionId: string,
    work: () => Promise<T>,
  ) => {
    const claim = await acquire(sessionId);
    const held: { done?: { readonly value: T } } = {};
    await run(claim, undefined, async () => {
      held.done = { value: await work() };
    });
    return held.done ?? null;
  };
  return {
    read,
    holdForCapture,
    async session(roundId: string, actorId: string, signal?: AbortSignal) {
      // Before the round lock: an admission already abandoned should cost nothing.
      if (signal?.aborted) throw mediaDeferred();
      const response = await admit(
        roundId,
        { kind: 'human', actorId },
        {
          untilMs: input.now() + MEDIA_ADMISSION_WAIT_MS,
          ...(signal ? { signal } : {}),
        },
      );
      return roundMediaAdmissionSchema.parse({
        version: response.version,
        roundId: response.roundId,
        state: response.state,
        mediaRoomName: response.mediaRoomName,
        grants: response.grants,
        peers: response.peers,
        ...(response.seenJudges ? { seenJudges: response.seenJudges } : {}),
        identity: response.identity,
        token: response.token,
        url: response.url,
        expiresAt: response.expiresAt,
        // Never a reason to refuse: without an answer the seat captures as usual.
        camera:
          (await input.cameraProfile?.(roundId).catch(() => undefined)) ??
          'standard',
      });
    },
    botToken: (scope: Scope, token: string) =>
      admit(scope.roundId, { kind: 'bot', scope, token }),
    /** The bot seat's own hearing in cross-examination (ISSUE-764). */
    botListenToken: (scope: Scope, token: string) =>
      admit(scope.roundId, { kind: 'bot', scope, token, hearing: true }),
    /**
     * The session's current seat bindings, for a listener whose peer bound
     * after it joined: a read, never a signed grant. An ended session has none.
     */
    async botPeers(scope: Scope) {
      const state = await snapshot(scope.roundId);
      return state.session.endedAt
        ? []
        : state.bindings.map((binding) => ({
            participantId: binding.roundParticipantId,
            identity: binding.identity,
          }));
    },
    reconcile,
    floorMoved,
    /**
     * Starts the Rounds that need a pass and are not already recovering here,
     * and resolves when those finish. A tick does not wait for the last one, so
     * one Round's slow pass never delays another's floor (ISSUE-972).
     * `listed` hears the live sessions' Rounds before any recovery runs.
     */
    async recoverActiveSessions(
      listed?: (
        roundIds: readonly string[],
        instants: readonly FloorInstant[],
      ) => void,
    ) {
      const tickedAt = input.now();
      // The row holds the clock's facts; the engine alone reads its checkpoint.
      const sessions = await input.store.activeMediaSessions({
        floorClock: floorClockFrom,
      });
      const listMs = input.now() - tickedAt;
      listed?.(
        sessions.map(({ roundId }) => roundId),
        floorInstants(sessions, listMs),
      );
      const due = recoveryDue(sessions, recovering, input.recoveryHeartbeatMs);
      if (sessions.some(floorDue))
        input.logger.log(
          'round.media.floor_tick',
          { durationMs: listMs },
          'A tick read its sessions with a floor due',
        );
      for (const { roundId, cause } of waitingFloors(sessions, recovering, due))
        input.logger.log(
          'round.media.floor_waiting',
          { roundId, cause },
          'A due floor waits for a later tick',
        );
      for (const session of due) recovering.add(session.roundId);
      await Promise.all(
        due.map(async (session) => {
          const startedAt = input.now();
          let failure: ReturnType<typeof recoveryFailureFields> | null = null;
          try {
            // A moved floor must not wait out the interval. A failed pass's own
            // finish already left its floor unserved (FAST-5), once.
            if (floorDue(session)) await floorMoved(session.roundId);
            else await reconcile(session.roundId);
          } catch (error) {
            failure = recoveryFailureFields(error);
            input.reporter.capture(error, {
              requestId: input.nextId(),
              route: '/api/rounds/:id/media/reconcile',
              errorCode: 'INFRASTRUCTURE',
            });
          } finally {
            recovering.delete(session.roundId);
            if (floorDue(session))
              input.logger.log(
                'round.media.floor_pass',
                {
                  roundId: session.roundId,
                  durationMs: input.now() - startedAt,
                  ...failure,
                },
                'A tick ran a pass for a due floor',
              );
          }
        }),
      );
    },
  };
}
