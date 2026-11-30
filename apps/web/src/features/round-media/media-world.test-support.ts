import { addMs } from '@daisy/clock';
import { isRoundOver, type RoundStatus } from '@daisy/protocol/round';
import {
  type MediaPhase,
  type MediaWindowFacts,
} from '@daisy/protocol/post-round-call';
import {
  type MediaRoomFacts,
  type MediaRoomFate,
} from '@daisy/protocol/media-room-fate';
import { createAppError } from '@daisy/errors';
import type { MediaSnapshot } from './projection';
import {
  fixedId,
  roundId,
  rules,
  seats,
  sessionId,
} from './media-world-seats.test-support';
export { fixedId } from './media-world-seats.test-support';
import type { MediaOperationInput, Store } from './operation-context';
import {
  createMediaVendor,
  type Grants,
  type Vendor,
} from './media-vendor.test-support';

type Access = {
  readonly beta: 'approved' | 'revoked';
  ageBand: 'adult';
  restricted: false;
};
type Admits = (access: Access) => boolean;
type Caller = { readonly actorId: string; readonly admits: Admits };

/**
 * One Round's durable media facts and one self-hosted LiveKit room, held in
 * memory behind the real media adapter. Vendor calls are journaled in order.
 */
export function createMediaWorld(
  options: {
    readonly status?: RoundStatus;
    readonly busyClaims?: number;
    /** Another worker claims the reconcile lease the instant each of ours finishes, as recovery does on a busy deployment. */
    readonly reclaimedAfterFinish?: boolean;
    /** The Round's host chose the post-round call (ADR 0127). */
    readonly postRoundCall?: boolean;
    /** Runs as the first vendor mutation begins (it may change state or throw). */
    readonly beforeFirstMutation?: () => void;
    /** An active Round this far from the end of its countdown; the whole countdown by default. */
    readonly countdownLeftMs?: number;
  } = {},
) {
  let roomName = fixedId('room');
  const waiting = new Set<string>();
  const priority = async (
    _sessionId: string,
    operation: string,
    owner?: string,
  ) => {
    if (operation === 'enter' || operation === 'leave') {
      if (owner === undefined)
        throw new Error('A media priority enter or leave names its owner');
      if (operation === 'enter') waiting.add(owner);
      else waiting.delete(owner);
    }
    return waiting.size > 0;
  };
  const journal: string[] = [];
  const reported: unknown[] = [];
  const failures = new Map<Vendor, number>();
  /** Store calls whose next transactions drop their connection (ISSUE-803). */
  const drops = new Map<'readMediaSession' | 'beginMediaMutation', number>();
  const drop = (call: 'readMediaSession' | 'beginMediaMutation') => {
    const left = drops.get(call) ?? 0;
    if (left <= 0) return;
    drops.set(call, left - 1);
    // As a bounded transaction surfaces a connection lost mid-transaction.
    throw createAppError(
      'INFRASTRUCTURE',
      'Connection dropped mid-transaction',
    );
  };
  const logged: string[] = [];
  const rooms = new Set<string>();
  const connected = new Map<string, Grants>();
  const eligible = new Map<string, boolean>(seats.map((s) => [s.id, true]));
  /** Every seat starts eligible and approved; the maps hold one entry per seat. */
  const eligibleOf = (seatId: string) => eligible.get(seatId) ?? true;
  const approved: Access = {
    beta: 'approved',
    ageBand: 'adult',
    restricted: false,
  };
  // Each seat's own fenced facts (ISSUE-714).
  const access = new Map<string, Access>(
    seats.map((s) => [s.id, { ...approved }]),
  );
  const accessOf = (seatId: string) => access.get(seatId) ?? approved;
  const bindings: { roundParticipantId: string; identity: string }[] = [];
  const pending = new Set<string>();
  let status = options.status ?? 'opening';
  let busy = options.busyClaims ?? 0;
  let leaseOwner: string | null = null;
  let reconciles = 0;
  let unsafeAt: string | null = null,
    endedAt: string | null = null,
    callOpenedAt: string | null = null,
    requested = 0,
    running = 0,
    served = 0,
    epoch = 0,
    mutations = 0,
    ids = 0;
  const now = '2026-10-22T00:00:00.000Z';
  const nextId = () => fixedId(`id${(ids += 1)}`);
  const fail = async (call: Vendor) => {
    const left = failures.get(call) ?? 0;
    if (left <= 0) return;
    failures.set(call, left - 1);
    throw new Error(`${call} unavailable`);
  };
  /** What the engine's phase rule reads, as the store reads it. */
  const mediaWindow = (): MediaWindowFacts => ({
    sourceVoided: false,
    status,
    now,
    finalSegmentEndedAt: null,
    postRoundCall: {
      optedIn: options.postRoundCall === true,
      status,
      sessionOpen: endedAt === null,
      roundEndedAt: isRoundOver(status) ? now : null,
      openedAt: callOpenedAt,
      vacantSince: null,
    },
  });
  /**
   * As the store does: the caller's rule over its own fenced facts. An
   * unseated caller is refused by its seat, which `snapshot` checks.
   */
  const admittedActor = (caller?: Caller) => {
    const seat = seats.find((entry) => entry.actorId === caller?.actorId);
    if (caller && seat && !caller.admits(accessOf(seat.id)))
      throw createAppError('AUTHORIZATION');
    return caller?.actorId;
  };
  /** The rule the operations inject, read for every human seat. */
  let rule: Admits = () => true;
  const snapshot = (actorId?: string): MediaSnapshot => {
    const participants = seats.map((seat) => ({
      ...seat,
      kind: 'human' as const,
      eligible: eligibleOf(seat.id),
    }));
    const caller =
      actorId === undefined
        ? null
        : (participants.find((s) => s.actorId === actorId && s.eligible) ??
          null);
    if (actorId !== undefined && !caller) throw createAppError('AUTHORIZATION');
    return {
      session: {
        roomOccupiedSid: null,
        roomSawCapture: false,
        id: sessionId,
        roundId,
        roomName,
        unsafeAt: unsafeAt && new Date(unsafeAt),
        endedAt: endedAt && new Date(endedAt),
      },
      round: {
        opening: null,
        id: roundId,
        status,
        // No segment has opened: an active Round here is in its countdown.
        currentStage: status === 'active' ? 'countdown' : null,
        botInterjections: false,
        control: { governedUntil: null, lapses: [], confirmedUntil: null },
        startedAt:
          status === 'opening'
            ? null
            : options.countdownLeftMs === undefined
              ? now
              : addMs(now, options.countdownLeftMs - rules.countdownMs),
        completedAt: null,
        outcome: null,
        rules,
        participants: seats.map((seat) => ({ ...seat })),
        checkpoint: {
          version: 2,
          prep_consumed_ms: { affirmative: 0, negative: 0 },
          prep: { phase: 'idle' },
          interjection: { phase: 'none' },
          request_cooldowns: [],
          incident: { phase: 'none' },
          start_gate: null,
          clock_stops: [],
        },
        segments: [],
      },
      participants,
      withdrawn: seats
        .filter((seat) => !rule(accessOf(seat.id)))
        .map((seat) => seat.id),
      caller,
      bindings: bindings.map((binding) => ({ ...binding, roomName })),
      now,
      finalSegmentEndedAt: null,
      mediaWindow: mediaWindow(),
      unresolved: pending.size > 0,
      reconciling: false,
    } as unknown as MediaSnapshot;
  };
  const binding = (participantId: string) => {
    let found = bindings.find((b) => b.roundParticipantId === participantId);
    if (!found) {
      found = { roundParticipantId: participantId, identity: nextId() };
      bindings.push(found);
    }
    return { sessionId, roomName, identity: found.identity };
  };
  const store = {
    readMediaSession: async (input: { actorId?: string; admits: Admits }) => {
      drop('readMediaSession');
      rule = input.admits;
      return snapshot(
        admittedActor(
          input.actorId === undefined
            ? undefined
            : { actorId: input.actorId, admits: input.admits },
        ),
      );
    },
    requestMediaReconcile: async () => ({
      sessionId,
      version: (requested += 1),
    }),
    mediaReconcileProgress: async () => ({ servedVersion: served }),
    claimMediaReconcile: async (request: { owner: string }) => {
      if (busy > 0) {
        busy -= 1;
        return { kind: 'busy' as const };
      }
      running = requested;
      leaseOwner = request.owner;
      reconciles += 1;
      return {
        kind: 'claimed' as const,
        fence: { sessionId, owner: request.owner, epoch: (epoch += 1) },
        roundId,
        roomName,
        unsafe: unsafeAt !== null,
        runningVersion: running,
      };
    },
    beginMediaMutation: async (request: {
      intent: { kind: string; identity: string | null };
      admits: Admits;
      authorize: (context: unknown) => void;
    }) => {
      if (mutations === 0) options.beforeFirstMutation?.();
      drop('beginMediaMutation');
      rule = request.admits;
      const participantId =
        bindings.find((b) => b.identity === request.intent.identity)
          ?.roundParticipantId ?? null;
      request.authorize({ ...snapshot(), participantId });
      const id = nextId();
      pending.add(id);
      mutations += 1;
      return id;
    },
    beginMediaMutations: async (request: {
      intents: readonly { kind: string; identity: string | null }[];
      admits: Admits;
      authorize: (context: unknown, intent: unknown) => void;
    }) => {
      if (mutations === 0 && request.intents.length > 0)
        options.beforeFirstMutation?.();
      drop('beginMediaMutation');
      rule = request.admits;
      for (const intent of request.intents) {
        const participantId =
          bindings.find((b) => b.identity === intent.identity)
            ?.roundParticipantId ?? null;
        request.authorize({ ...snapshot(), participantId }, intent);
      }
      return request.intents.map(() => {
        const id = nextId();
        pending.add(id);
        mutations += 1;
        return id;
      });
    },
    settleMediaMutation: async (id: string) => {
      pending.delete(id);
    },
    settleMediaMutations: async (outcomes: readonly { id: string }[]) => {
      for (const { id } of outcomes) pending.delete(id);
    },
    mediaSessionUncertain: async () => {
      drop('readMediaSession');
      return unsafeAt !== null || pending.size > 0;
    },
    markMediaUnsafe: async () => {
      unsafeAt ??= now;
    },
    prepareMediaAbsenceProof: async (fence: object) => ({
      ...fence,
      mutationHorizon: mutations,
    }),
    finishMediaReconcile: async (request: {
      absenceProof: { mutationHorizon: number } | null;
      roomFate: (facts: MediaRoomFacts) => MediaRoomFate;
      mediaPhase: (facts: MediaWindowFacts) => MediaPhase;
    }) => {
      served = running;
      leaseOwner = options.reclaimedAfterFinish ? 'recovery-worker' : null;
      const phase = request.mediaPhase(mediaWindow());
      const terminal = phase === 'closed';
      const kept = bindings.filter((binding) =>
        eligible.get(binding.roundParticipantId),
      );
      const fate = request.roomFate({
        nowMs: 0,
        terminal,
        ended: endedAt !== null,
        absenceProven: request.absenceProof?.mutationHorizon === mutations,
        seatRevoked: kept.length !== bindings.length,
        uncertainSinceMs: unsafeAt !== null || pending.size > 0 ? 0 : null,
        lastOccupiedSid: null,
        sawCapture: false,
        seen: null,
        call:
          phase === 'post-round-call-opening'
            ? 'opening'
            : phase === 'post-round-call'
              ? 'open'
              : 'none',
      });
      const uncertain = unsafeAt !== null || pending.size > 0;
      if (fate.kind !== 'keep') {
        pending.clear();
        unsafeAt = null;
      }
      if (fate.kind === 'end') endedAt ??= now;
      if (fate.kind === 'rotate') {
        bindings.splice(0, bindings.length, ...kept);
        roomName = nextId();
      }
      if (fate.kind === 'open-post-round-call') {
        roomName = nextId();
        callOpenedAt = now;
      }
      return {
        safe: fate.kind !== 'keep' || !uncertain,
        ended: fate.kind === 'end',
        fate,
      };
    },
    ensureBinding: async (input: {
      caller: Caller;
      mediaPhase: (facts: MediaWindowFacts) => MediaPhase;
    }) => {
      const phase = input.mediaPhase(mediaWindow());
      if (phase === 'closed')
        throw createAppError('CONFLICT', 'Round media has ended');
      if (phase === 'post-round-call-opening')
        throw createAppError('INFRASTRUCTURE', 'Media recovery is unresolved');
      const seat = snapshot(admittedActor(input.caller)).caller;
      // As the store: only a seated caller is bound.
      if (seat === null) throw createAppError('AUTHORIZATION');
      return binding(seat.id);
    },
    issueMediaToken: async <T>(input: {
      principal: { kind: 'human'; actorId: string };
      admits: Admits;
      reconcileOwner?: string;
      sign: (context: unknown) => Promise<T>;
    }) => {
      rule = input.admits;
      const state = snapshot(
        admittedActor({ actorId: input.principal.actorId, admits: rule }),
      );
      // As the store: a live lease refuses unless the caller holds it.
      const foreignLease =
        leaseOwner !== null && leaseOwner !== input.reconcileOwner;
      if (
        state.session.endedAt ||
        state.session.unsafeAt ||
        state.unresolved ||
        foreignLease
      )
        throw createAppError('INFRASTRUCTURE', 'Media recovery is unresolved');
      if (state.caller === null) throw createAppError('AUTHORIZATION');
      const participantId = state.caller.id;
      return input.sign({
        ...state,
        participantId,
        binding: {
          ...binding(participantId),
          roundParticipantId: participantId,
        },
      });
    },
    // Never passed, so each recover call in these tests is a pass.
    activeMediaSessions: async () =>
      endedAt
        ? []
        : [
            {
              roundId,
              now: '2026-01-01T00:00:00.000Z',
              lastPassAt: null,
              roundChangedAt: '2026-01-01T00:00:00.000Z',
              roundStatus: status,
              sourceVoided: false,
              finalSegmentEndedAt: null,
              postRoundCall: mediaWindow().postRoundCall,
              unsafe: false,
              claimWait: null,
              lastPassClean: true,
              clock: {
                startedAt: null,
                countdownMs: 0,
                segmentTotal: 0,
                prepBudgetMs: null,
                activePrep: null,
                segmentCount: 0,
                lastSegment: null,
              },
            },
          ],
  } as unknown as Store;
  const media = createMediaVendor({ journal, rooms, connected, fail });
  const input: MediaOperationInput = {
    observeIncident: async () => undefined,
    awaitCapture: async () => undefined,
    recoveryHeartbeatMs: 0,
    governs: () => true,
    priority,
    store,
    media,
    readCaptureHeard: async () => null,
    urlsFor: () => ({
      publicUrl: 'wss://media.daisy.invalid',
      workerUrl: 'ws://worker.daisy.invalid',
    }),
    nextId,
    reporter: { capture: (error: unknown) => void reported.push(error) },
    logger: {
      log: (event: string) => void logged.push(event),
    } as unknown as MediaOperationInput['logger'],
    deadline: (work) => work,
    wait: async () => undefined,
    now: () => 0,
  };
  return {
    input,
    roundId,
    roomName,
    seats,
    journal,
    reported,
    rooms,
    connected,
    sessionId,
    logged,
    /** Drop the connection of the next `times` transactions of one store call. */
    drop: (call: 'readMediaSession' | 'beginMediaMutation', times = 1) =>
      void drops.set(call, times),
    /** Fail the next `times` calls of one vendor operation. */
    fail: (call: Vendor, times = 1) => void failures.set(call, times),
    /** A participant that joined with its minted identity and grants. */
    connect: (participantId: string, grants: Grants) =>
      void connected.set(binding(participantId).identity, grants),
    identity: (participantId: string) => binding(participantId).identity,
    revoke: (participantId: string, value = false) =>
      void eligible.set(participantId, value),
    /** The seat's account is approved again (a withdrawal undone). */
    readmit: (participantId: string) => void access.delete(participantId),
    /** An operator's beta revoke of the seat's account; membership stays (ISSUE-714). */
    withdraw: (participantId: string) =>
      void access.set(participantId, {
        beta: 'revoked',
        ageBand: 'adult',
        restricted: false,
      }),
    end: () => {
      status = 'completed';
    },
    /** Another reconcile holds the session for our next `times` claims. */
    holdClaims: (times: number) => {
      busy = times;
    },
    /** A vendor write left unsettled, as an in-flight or unknown outcome. */
    pend: () => void pending.add(nextId()),
    /** The session marked unsafe with every vendor write settled. */
    markUnsafe: () => void (unsafeAt ??= now),
    /** Reconcile leases claimed so far. */
    reconciles: () => reconciles,
    /** The session's current room name, which a rotation or a call's opening changes. */
    currentRoom: () => roomName,
    state: () => ({
      unsafe: unsafeAt !== null,
      ended: endedAt !== null,
      pending: pending.size,
      served,
    }),
    snapshot,
  };
}
