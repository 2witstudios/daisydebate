import { createAppError, isRefusal } from '@daisy/errors';
import { MEDIA_CALL_TIMEOUT_MS, type MediaVendor } from '@daisy/media';
import {
  changedMediaGrants,
  mediaRoomFate,
  mediaPhase,
  mediaRoomLost,
  nextRoomVacancy,
  type MediaObservation,
  type RoundMediaGrants,
} from '@daisy/debate-engine';
import {
  admissionRevoked,
  callOpening,
  conversationHeldOverdue,
  mediaEnded,
  mediaPhaseOf,
  mediaRuntime,
  seatGrants,
  type MediaSnapshot,
} from './projection';
import type {
  Claim,
  Principal,
  Store,
  MediaOperationInput,
} from './operation-context';
import { OperationTimedOut } from '@daisy/observability';
import { isDebatingSeat } from '@daisy/protocol/seats';
import { isRoundRunning } from '@daisy/protocol/round';
import { roundStartPolicy } from '@daisy/protocol/round-start-policy';
import { type MediaRoomRead } from '@daisy/protocol/media-room-fate';
import { createMediaMutations } from './mutation';
import { closeContradicted } from './reconciliation/model/close-authority';
import {
  initialMediaPass,
  nextMediaPass,
  initiallyCleaned,
  mediaPassCompletion,
  mediaPassObservation,
  mediaPassReply,
  type HeldOutcome,
  type RoomReconcileOutcome,
} from './reconciliation/model/pass-outcome';

/** What a vendor mutation's authorization reads, under its locks. */
type AuthorizeContext = Parameters<
  Parameters<Store['beginMediaMutations']>[0]['authorize']
>[0];
type KnownPublisher = {
  identity: string;
  participantId: string;
  grants: RoundMediaGrants;
  restricted: boolean;
};
type KnownPublishers = {
  readonly known: KnownPublisher[];
  readonly state: MediaSnapshot;
  readonly current: Awaited<ReturnType<MediaVendor['publicationPermissions']>>;
};
const differs = (
  identity: string,
  current: RoundMediaGrants,
  desired: RoundMediaGrants,
) =>
  changedMediaGrants(
    [{ identity, grants: current }],
    [{ identity, grants: desired }],
  ).length > 0;
/**
 * Past one vendor call's own timeout, so a live node's blip has answered. It does not
 * bound the provider: a reclaiming delete can make three calls, so a late create can still
 * leave an empty room under the old name, which closes itself by `empty_timeout`.
 */
const roomFate = mediaRoomFate(MEDIA_CALL_TIMEOUT_MS + 1_000);
/** One pass's read of the room, in the two views its readers need. */
type RoomRead = {
  readonly vendor: MediaRoomRead;
  readonly observation: MediaObservation;
  readonly publishers: KnownPublishers | null;
};
const needsCleanup = (state: MediaSnapshot, claim: Claim) =>
  Boolean(
    claim.unsafe ||
    state.session.unsafeAt ||
    state.unresolved ||
    admissionRevoked(state) ||
    mediaEnded(state) ||
    // The Round's room goes before the post-round call gets its own (ADR 0127).
    callOpening(state),
  );
/**
 * A post-round call that looks over only because its room was stored empty
 * for the grace, with nothing else calling for teardown. Someone may have
 * come back since without a new token, so the room is read before it is
 * deleted (ADR 0127).
 */
const vacancyDue = (state: MediaSnapshot, claim: Claim) =>
  mediaEnded(state) &&
  !(
    claim.unsafe ||
    state.session.unsafeAt ||
    state.unresolved ||
    admissionRevoked(state)
  ) &&
  mediaPhase({
    ...state.mediaWindow,
    postRoundCall: { ...state.mediaWindow.postRoundCall, vacantSince: null },
  }) === 'post-round-call';
/** The room as this pass read it, for the platform-incident hook. */
const roomObservation = (
  listed: readonly {
    readonly identity: string;
    readonly capture: boolean;
  }[],
  state: MediaSnapshot,
  speakerHeard: boolean | null = null,
): MediaObservation => {
  const seatOf = (identity: string) =>
    state.bindings.find((binding) => binding.identity === identity);
  return {
    kind: 'room',
    captureListed: listed.some((entry) => entry.capture),
    seatsListed: state.participants
      .filter(
        (seat) =>
          seat.kind === 'human' && seat.eligible && isDebatingSeat(seat.seat),
      )
      .every((seat) =>
        listed.some(
          (entry) => seatOf(entry.identity)?.roundParticipantId === seat.id,
        ),
      ),
    speakerHeard,
  };
};

/**
 * Whether the room's creation admits `admission`'s own seat. A human
 * revoked after binding is refused here too (ISSUE-714). A seat's
 * `eligible` means it may publish; a bot that only hears is admitted by the
 * projected hearing seats instead.
 */
const admitsCreator = (context: AuthorizeContext, admission: Principal) => {
  const seat = context.participants.find((seat) =>
    admission.kind === 'human'
      ? seat.actorId === admission.actorId && seat.kind === 'human'
      : seat.id === admission.scope.roundParticipantId && seat.kind === 'bot',
  );
  if (!seat || context.withdrawn.includes(seat.id)) return false;
  return admission.kind === 'bot' && admission.hearing
    ? context.hearing.includes(seat.id)
    : seat.eligible;
};

export function createMediaReconcileRun(
  input: MediaOperationInput,
  buildProjection: Parameters<Store['readMediaSession']>[0]['buildProjection'],
  readSnapshot: (roundId: string, actorId?: string) => Promise<MediaSnapshot>,
  /** Told as a pass's finish has freed its lease, before the pass's tail. */
  freed: (fence: Claim['fence']) => void = () => undefined,
) {
  // Raised from here, not the sweep, because a dead sweep is the likely cause.
  const heldAlerted = new Set<string>();
  const snapshot = async (roundId: string, actorId?: string) => {
    const state = await readSnapshot(roundId, actorId);
    if (
      !heldAlerted.has(roundId) &&
      conversationHeldOverdue(state, input.nextId)
    ) {
      heldAlerted.add(roundId);
      input.logger.log(
        'broadcast.conversation_held_long',
        { roundId },
        'Conversation held over 30 s waiting for the audience observer',
      );
    }
    return state;
  };
  const { deferred, mutate, mutateAll } = createMediaMutations(
    input,
    buildProjection,
  );
  /** Tells the incident hook what this pass saw of the room. */
  const reportToIncident = (
    state: MediaSnapshot,
    observation: MediaObservation,
  ) =>
    input.observeIncident({
      roundId: state.round.id,
      observation,
      nowMs: input.now(),
      known: {
        incident: state.round.checkpoint.incident,
        status: state.round.status,
      },
    });
  const removeRoom = async (claim: Claim) => {
    if (await input.deadline(input.media.exists(claim.roomName))) {
      await mutate(
        claim,
        { kind: 'delete', identity: null, payload: {} },
        () => undefined,
      );
    }
    // A late write after this read reaches only the room this proof retires (ADR 0110).
    const proof = await input.store.prepareMediaAbsenceProof(claim.fence);
    return (await input.deadline(input.media.exists(claim.roomName)))
      ? null
      : proof;
  };
  /**
   * Creates the room for `admission`, or returns `{ refused }` when the
   * admission itself is refused here: its own claim (`ensureBotBinding`) or
   * this creation's judgement of the caller. Only that refusal reaches the
   * caller; a lease or permission race met anywhere else stays
   * infrastructure, which retries.
   */
  const createRoom = async (
    claim: Claim,
    admission: Principal,
  ): Promise<
    { readonly acknowledged: boolean } | { readonly refused: unknown }
  > => {
    if (admission.kind === 'bot')
      try {
        await input.store.ensureBotBinding({
          principal: admission,
          buildProjection,
          mediaPhase,
        });
      } catch (error) {
        if (isRefusal(error)) return { refused: error };
        throw error;
      }
    let refused: unknown;
    const refuse = (error: unknown) => {
      refused = error;
      return error;
    };
    try {
      return await mutate(
        claim,
        { kind: 'create', identity: null, payload: {} },
        (context) => {
          // The Round ended under this admission and its call is not open
          // yet: the caller comes back, as every other opening path says.
          if (callOpening(context)) throw createAppError('INFRASTRUCTURE');
          if (mediaEnded(context) || admissionRevoked(context))
            throw refuse(createAppError('CONFLICT'));
          if (!admitsCreator(context, admission))
            throw refuse(createAppError('AUTHORIZATION'));
        },
      );
    } catch (error) {
      // Only that very refusal; a fault after it (rollback, abort) stays a fault.
      if (refused !== undefined && error === refused) return { refused };
      throw error;
    }
  };
  /**
   * `listing` is a participant list already under way, read with the room;
   * `read` is the pass's own snapshot, which the listing maps onto. A
   * participant connects only with a token signed under an earlier lease, so
   * its binding is in that snapshot, and every write is still checked under
   * the Round lock (FAST-2). Only a room this pass created reads afresh.
   */
  const knownPublishers = async (
    claim: Claim,
    listing?: Promise<KnownPublishers['current']>,
    read?: MediaSnapshot,
  ): Promise<KnownPublishers> => {
    const current = await (listing ??
      input.deadline(input.media.publicationPermissions(claim.roomName)));
    const state = read ?? (await snapshot(claim.roundId));
    const known = current.flatMap((entry) => {
      const binding = state.bindings.find(
        (binding) => binding.identity === entry.identity,
      );
      return binding
        ? [{ ...entry, participantId: binding.roundParticipantId }]
        : [];
    });
    return { known, state, current };
  };
  /** One permissions write for `identity`, as LiveKit takes it. */
  const permissionsIntent = (identity: string, grants: RoundMediaGrants) => ({
    kind: 'permissions' as const,
    identity,
    payload: { ...grants, publish: [...grants.publish] },
  });
  /** Each change as the write it is, and the identity it was planned for. */
  type Planned = { readonly entry: KnownPublisher; grants: RoundMediaGrants };
  /** `grants` less any source `entry` does not publish already: no open. */
  const heldBack = (
    entry: KnownPublisher,
    grants: RoundMediaGrants,
  ): RoundMediaGrants => ({
    ...grants,
    publish: grants.publish.filter((source) =>
      entry.grants.publish.includes(source),
    ),
  });
  const plannedFor = (planned: readonly Planned[], identity: string | null) => {
    const found = planned.find(({ entry }) => entry.identity === identity);
    if (!found) throw createAppError('INVARIANT');
    return found;
  };
  /**
   * A close is checked under the Round lock too (FAST-2): one that takes away
   * what the freshest checkpoint grants was planned from an older one, so it
   * is refused before it is sent and the pass that follows plans afresh.
   */
  const authorizeClose =
    (planned: readonly Planned[]) =>
    (
      context: AuthorizeContext,
      intent: { readonly identity: string | null },
    ) => {
      const { entry, grants } = plannedFor(planned, intent.identity);
      if (
        closeContradicted({
          current: entry.grants,
          planned: grants,
          fresh: seatGrants(context, entry.participantId, input.nextId),
        })
      )
        throw createAppError('CONFLICT', 'Media authority changed');
    };
  /**
   * Closes against the snapshot the publishers were read with: nothing was
   * written in between, and each close is authorized under the lock, so a
   * second read would only delay the floor change (ISSUE-572). Every close is
   * one batch, sent together (FAST-4).
   */
  const closeStale = async (
    claim: Claim,
    known: KnownPublisher[],
    state: MediaSnapshot,
  ) => {
    const closes: Planned[] = known.flatMap((entry) => {
      const desired = seatGrants(state, entry.participantId, input.nextId);
      if (
        entry.grants.publish.every((source) => desired.publish.includes(source))
      )
        return [];
      return [
        {
          entry,
          grants: {
            ...desired,
            publish: entry.grants.publish.filter((source) =>
              desired.publish.includes(source),
            ),
            subscribe: entry.grants.subscribe && desired.subscribe,
          },
        },
      ];
    });
    const result = await mutateAll(
      claim,
      closes.map(({ entry, grants }) =>
        permissionsIntent(entry.identity, grants),
      ),
      authorizeClose(closes),
    );
    if (!result.acknowledged) return 'failed' as const;
    for (const close of closes) close.entry.grants = close.grants;
    return closes.length > 0 ? ('closed' as const) : ('none' as const);
  };
  const authorizePermissions =
    (known: KnownPublisher[], planned: readonly Planned[]) =>
    (
      context: AuthorizeContext,
      intent: { readonly identity: string | null },
    ) => {
      const { entry, grants } = plannedFor(planned, intent.identity);
      const fresh = seatGrants(context, entry.participantId, input.nextId);
      // Governance is read again here, just before the write: a change
      // planned while it held must not open once it has run short (ADR 0943).
      const expected = input.governs() ? fresh : heldBack(entry, fresh);
      if (differs(entry.identity, expected, grants))
        throw createAppError('CONFLICT', 'Media authority changed');
      const staleMicrophone = known.some(
        (other) =>
          other.grants.publish.includes('microphone') &&
          !seatGrants(
            context,
            other.participantId,
            input.nextId,
          ).publish.includes('microphone'),
      );
      if (grants.publish.includes('microphone') && staleMicrophone)
        throw createAppError('CONFLICT', 'Microphone closure required');
    };
  /** Every open and change is one batch, after every stale microphone has closed. */
  /**
   * `planned` is the snapshot the room was read with. A close changes no
   * checkpoint, and every open is checked against the locked checkpoint anyway,
   * so a second read would only delay the floor (FAST-4, FAST-7). Only a start
   * gate this pass committed rereads first.
   */
  const applyPermissions = async (
    claim: Claim,
    known: KnownPublisher[],
    planned?: MediaSnapshot,
  ) => {
    const state = planned ?? (await snapshot(claim.roundId));
    const wanted: Planned[] = known.flatMap((entry) => {
      const grants = seatGrants(state, entry.participantId, input.nextId);
      return entry.restricted && !differs(entry.identity, entry.grants, grants)
        ? []
        : [{ entry, grants }];
    });
    // Without floor governance this process opens no publishing (ADR 0943):
    // the floor guard may be closing it, and only a governing web reopens.
    // A change is narrowed to what its participant already publishes, so its
    // subscription and hiding still move. What is held back is not a failed
    // pass: the heartbeat's next pass, or the guard's report, opens it once
    // web governs, at the normal pace.
    const governs = input.governs();
    const changes = wanted.flatMap(({ entry, grants }) => {
      const allowed = governs ? grants : heldBack(entry, grants);
      return governs || differs(entry.identity, entry.grants, allowed)
        ? [{ entry, grants: allowed }]
        : [];
    });
    const result = await mutateAll(
      claim,
      changes.map(({ entry, grants }) =>
        permissionsIntent(entry.identity, grants),
      ),
      authorizePermissions(known, changes),
    );
    if (!result.acknowledged) return false;
    for (const change of changes) change.entry.grants = change.grants;
    return true;
  };
  /**
   * Reconciles the room. The admission's own refusal, if met, is returned;
   * otherwise whether every vendor write this needed was acknowledged.
   */
  /** The human seats with a microphone open now, and whether capture reads each. */
  const speakersHeard = async (
    current: readonly {
      readonly identity: string;
      readonly microphoneTrack: string | null;
    }[],
    state: MediaSnapshot,
  ) => {
    const speakers = state.bindings.flatMap((binding) => {
      const seat = state.participants.find(
        (row) => row.id === binding.roundParticipantId,
      );
      return seat?.kind === 'human' &&
        seatGrants(state, seat.id, input.nextId).publish.includes('microphone')
        ? [{ seatId: seat.id, identity: binding.identity }]
        : [];
    });
    return Promise.all(
      speakers.map(async ({ seatId, identity }) => {
        const track = current.find(
          (entry) => entry.identity === identity,
        )?.microphoneTrack;
        // A failed read is not yet heard, and the next pass asks again.
        const heard = track
          ? (await input
              .readCaptureHeard(state.round.id, track)
              .catch(() => null)) === seatId
          : false;
        return { seatId, heard };
      }),
    );
  };
  /**
   * While a Round is held: whether capture reads the speaker's microphone in this room.
   * Null when no human holds the floor.
   */
  const speakerHeard = async (
    current: Parameters<typeof speakersHeard>[0],
    state: MediaSnapshot,
  ) => {
    if (state.round.checkpoint.incident.phase !== 'paused') return null;
    const speakers = await speakersHeard(current, state);
    return speakers.length === 0 ? null : speakers.every(({ heard }) => heard);
  };
  /**
   * Before opening the next speaker's microphone, say capture is awaited for them, so its
   * report can never arrive first. A failure here only means the clock does not wait.
   */
  /** Whether it asked capture to hold the clock, which may commit a start gate. */
  const awaitCapture = async (
    current: Parameters<typeof speakersHeard>[0],
    state: MediaSnapshot,
  ): Promise<boolean> => {
    const position = mediaRuntime(state, input.nextId).position(state.now);
    if (
      position.nextSegment === null ||
      position.openSegment !== null ||
      position.countdownRemainingMs === null ||
      position.countdownRemainingMs > roundStartPolicy.microphoneLeadMs ||
      state.round.checkpoint.start_gate?.sequence ===
        position.nextSegment.sequence
    )
      return false;
    const seats = (await speakersHeard(current, state))
      .filter(({ heard }) => !heard)
      .map(({ seatId }) => seatId);
    // Everyone heard, or a bot speaks: nothing to wait for, so the Round's lock stays free.
    if (seats.length === 0) return false;
    await input.awaitCapture(state.round.id, seats).catch(() => undefined);
    return true;
  };
  /** Whether the room's node answers; only its own answer or its silence says it is gone. */
  const roomAnswers = (room: string) =>
    input.media.someNodeDown()
      ? input
          .deadline(input.media.roomAnswers(room))
          .catch((error) => (error instanceof OperationTimedOut ? false : null))
      : Promise.resolve(null);
  /** What this pass reads of the room before it changes anything. */
  const readRoom = async (
    claim: Claim,
    before: MediaSnapshot,
  ): Promise<RoomRead> => {
    // The room and its participants are read together (FAST-4). An absent
    // room's listing is dropped, and no snapshot is taken for it.
    const listing = input.deadline(
      input.media.publicationPermissions(claim.roomName),
    );
    listing.catch(() => undefined);
    const sid = await input.deadline(input.media.roomSid(claim.roomName));
    if (sid === null)
      return {
        vendor: { kind: 'absent' },
        observation: roomObservation([], before),
        publishers: null,
      };
    const publishers = await knownPublishers(claim, listing, before);
    const { current, state } = publishers;
    const observation = roomObservation(
      current,
      state,
      await speakerHeard(current, state),
    );
    return {
      vendor: {
        kind: 'read',
        sid,
        empty: current.length === 0,
        captureListed: observation.kind === 'room' && observation.captureListed,
        answered: await roomAnswers(claim.roomName),
      },
      observation,
      publishers,
    };
  };
  const reconcileRoom = async (
    claim: Claim,
    admission: Principal | undefined,
    before: MediaSnapshot,
    read: RoomRead,
  ): Promise<RoomReconcileOutcome> => {
    // Nothing is written to a room the session is about to leave.
    if (
      mediaRoomLost({
        lastOccupiedSid: before.session.roomOccupiedSid,
        sawCapture: before.session.roomSawCapture,
        seen: read.vendor,
        call: mediaPhaseOf(before) === 'post-round-call' ? 'open' : 'none',
      })
    )
      return { lost: true };
    if (read.publishers === null) {
      if (!admission) return { settled: true };
      const created = await createRoom(claim, admission);
      if ('refused' in created) return created;
      if (!created.acknowledged) return { settled: false };
    }
    const { known, state, current } =
      read.publishers ?? (await knownPublishers(claim));
    // Capture is the Round's: a post-round call has none to wait for.
    const gated =
      mediaPhaseOf(state) === 'round' && (await awaitCapture(current, state));
    const closed = await closeStale(claim, known, state);
    if (closed === 'failed') return { settled: false };
    // The room's snapshot plans the opens unless the capture wait may have
    // committed a start gate since.
    return {
      settled: await applyPermissions(
        claim,
        known,
        gated ? undefined : state,
      ),
    };
  };
  /** The caller's step under the lease; its failure is returned, not thrown. */
  const runHeld = async (
    whileHeld?: () => Promise<void>,
  ): Promise<HeldOutcome> => {
    try {
      await whileHeld?.();
      return { kind: 'succeeded' };
    } catch (error) {
      return { kind: 'failed', error };
    }
  };
  /**
   * One reconcile under `claim`. `whileHeld` runs after a successful
   * reconcile and before the lease is released, so no other reconcile can
   * change the session in between (ISSUE-534); its own failure reaches the
   * caller after the release and never marks the session unsafe. The
   * admission's own refusal, if the reconcile met one, is returned, not
   * thrown, so the caller can say why it was refused.
   *
   * Only a domain answer changes the room: a definite refusal, or a session
   * already unsafe, ended or revoked. Any other failure (a dropped
   * connection, a timeout, an aborted transaction) is retryable. The pass is
   * deferred: the session is never marked unsafe for it, the room stays, and
   * the failure reaches the caller, which retries with its own backoff
   * (ISSUE-803).
   */
  return async (
    claim: Claim,
    admission?: Principal,
    whileHeld?: () => Promise<void>,
  ) => {
    let outcome = initialMediaPass();
    try {
      const state = await snapshot(claim.roundId);
      outcome = nextMediaPass(outcome, { type: 'snapshot', state });
      if (vacancyDue(state, claim)) {
        // Only this pass's own look at the room may end a call for emptiness.
        const read = await readRoom(claim, state);
        outcome = nextMediaPass(outcome, { type: 'room-read', read });
        if (read.vendor.kind === 'read' && !read.vendor.empty)
          outcome = nextMediaPass(outcome, { type: 'occupied-call' });
        else {
          outcome = nextMediaPass(outcome, {
            type: 'cleanup-started',
            phase: 'initial',
          });
          outcome = nextMediaPass(outcome, {
            type: 'cleanup-completed',
            proof: await removeRoom(claim),
          });
        }
      } else if (needsCleanup(state, claim)) {
        outcome = nextMediaPass(outcome, {
          type: 'cleanup-started',
          phase: 'initial',
        });
        outcome = nextMediaPass(outcome, {
          type: 'cleanup-completed',
          proof: await removeRoom(claim),
        });
      } else {
        const read = await readRoom(claim, state);
        outcome = nextMediaPass(outcome, { type: 'room-read', read });
        const room = await reconcileRoom(claim, admission, state, read);
        outcome = nextMediaPass(outcome, { type: 'room-result', result: room });
        if ('settled' in room)
          outcome = nextMediaPass(outcome, {
            type: 'held-result',
            result: await runHeld(whileHeld),
          });
      }
    } catch (error) {
      outcome = nextMediaPass(outcome, {
        type: 'pass-failed',
        error,
        expected: isRefusal(error),
      });
    } finally {
      try {
        // Only the two facts cleanup decides on, not a locked snapshot (FAST-4).
        if (
          !initiallyCleaned(outcome) &&
          (await input.store.mediaSessionUncertain(claim.fence.sessionId))
        ) {
          outcome = nextMediaPass(outcome, {
            type: 'cleanup-started',
            phase: 'closing',
          });
          outcome = nextMediaPass(outcome, {
            type: 'cleanup-completed',
            proof: await removeRoom(claim),
          });
        }
      } catch (error) {
        outcome = nextMediaPass(outcome, { type: 'closing-failed', error });
      }
      const finished = await input.store
        .finishMediaReconcile({
          mediaPhase,
          ...claim.fence,
          ...mediaPassCompletion(outcome),
          roomFate,
          roomVacancy: nextRoomVacancy,
        })
        .finally(() => freed(claim.fence));
      // Best effort, outside the journal: no token names this room any more, and a create
      // inside the delete clears what a dead node left listed in LiveKit's Redis.
      if (finished.fate.kind === 'rotate' && finished.fate.cause === 'lost')
        void input.media.deleteRoom(claim.roomName).catch(() => undefined);
      if (finished.fate.kind === 'rotate')
        input.logger.log(
          'round.media.room_retired',
          { roundId: claim.roundId, cause: finished.fate.cause },
          'The session left its room for a fresh one',
        );
      // The incident hook is the Round's: a post-round call has no Round to pause.
      const observed = mediaPassObservation(outcome);
      if (observed && isRoundRunning(observed.state.round.status))
        await reportToIncident(observed.state, observed.observation);
    }
    const reply = mediaPassReply(outcome);
    if (reply.kind === 'defer') {
      deferred(reply.error);
      throw reply.error;
    }
    if (reply.kind === 'held-failed') throw reply.error;
    return reply.refusal;
  };
}
