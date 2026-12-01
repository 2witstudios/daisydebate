import type { MediaSessionStore } from '@daisy/db/stores/media-sessions';
import { instantMs } from '@daisy/clock';
import { mediaBindingRevoked } from '@daisy/protocol/media-binding-authority';
import {
  createRoundRuntime,
  inPreRoundPrep,
  mediaGrants,
  mediaPhase,
  postRoundCallGrants,
} from '@daisy/debate-engine';
import { conversational } from '@daisy/protocol/runtime';
import { isJudgeSeat } from '@daisy/protocol/seats';
import { type RoundMediaState } from '@daisy/protocol/round-media';

type Store = MediaSessionStore['mediaSessions'];
export type MediaSnapshot = NonNullable<
  Awaited<ReturnType<Store['readMediaSession']>>
>;
export const mediaRuntime = (
  context: Pick<MediaSnapshot, 'round'>,
  nextId: () => string,
) =>
  createRoundRuntime({
    ...context.round,
    round: context.round,
    nextSegmentId: nextId,
  });
/** Where this snapshot's media stands, by the engine's one rule. */
export const mediaPhaseOf = (snapshot: Pick<MediaSnapshot, 'mediaWindow'>) =>
  mediaPhase(snapshot.mediaWindow);
export const mediaEnded = (snapshot: Pick<MediaSnapshot, 'mediaWindow'>) =>
  mediaPhaseOf(snapshot) === 'closed';
/** A post-round call waits for the Round's room to be proven gone (ADR 0127). */
export const callOpening = (snapshot: Pick<MediaSnapshot, 'mediaWindow'>) =>
  mediaPhaseOf(snapshot) === 'post-round-call-opening';
const onCall = (snapshot: Pick<MediaSnapshot, 'mediaWindow'>) =>
  mediaPhaseOf(snapshot) === 'post-round-call';
/** This seat itself has lost its place, as opposed to another's revocation rotating the room. */
export const ownSeatRevoked = (
  snapshot: Pick<MediaSnapshot, 'participants'>,
  participantId: string,
) => mediaBindingRevoked(snapshot.participants, participantId);

/** Issued old-room tokens require rotation; departed unbound seats cannot veto it. */
export const admissionRevoked = (
  snapshot: Pick<MediaSnapshot, 'participants'> & {
    readonly bindings: readonly { readonly roundParticipantId: string }[];
  },
) =>
  snapshot.bindings.some((binding) =>
    mediaBindingRevoked(snapshot.participants, binding.roundParticipantId),
  );

/**
 * A seat's media grants. A withdrawn seat (a human whose participant access
 * was revoked, ISSUE-714) gets none: the next reconcile demotes it in the
 * room. Only that seat is treated as ineligible, so every other seat's
 * grants, the opponent's floor included, are computed as before.
 */
export const seatGrants = (
  snapshot: Pick<
    MediaSnapshot,
    | 'round'
    | 'now'
    | 'finalSegmentEndedAt'
    | 'participants'
    | 'withdrawn'
    | 'conversationHeld'
    | 'cameraHeld'
    | 'mediaWindow'
  >,
  participantId: string,
  nextId: () => string,
) => {
  if (onCall(snapshot)) {
    const seat = snapshot.participants.find(
      (candidate) => candidate.id === participantId,
    );
    return postRoundCallGrants(
      seat && snapshot.withdrawn.includes(participantId)
        ? { ...seat, eligible: false }
        : seat,
    );
  }
  return mediaGrants({
    participants: snapshot.withdrawn.includes(participantId)
      ? snapshot.participants.map((seat) =>
          seat.id === participantId ? { ...seat, eligible: false } : seat,
        )
      : snapshot.participants,
    participantId,
    rules: snapshot.round.rules,
    position: mediaRuntime(snapshot, nextId).position(snapshot.now),
    now: snapshot.now,
    inPreRoundPrep:
      snapshot.round.opening !== null &&
      inPreRoundPrep({
        opening: snapshot.round.opening.state,
        seed: snapshot.round.opening.seed,
        now: snapshot.now,
      }),
    finalSegmentEndedAt: snapshot.finalSegmentEndedAt,
    conversationHeld: snapshot.conversationHeld,
    cameraHeld: snapshot.cameraHeld,
  });
};

const HELD_ALERT_MS = 30_000;

/** Conversation that should be open has waited too long for the observer (ADR 0099). */
export const conversationHeldOverdue = (
  snapshot: Pick<
    MediaSnapshot,
    'round' | 'now' | 'finalSegmentEndedAt' | 'conversationHeld' | 'mediaWindow'
  >,
  nextId: () => string,
): boolean => {
  // Only the Round's own conversation waits on an observer.
  if (!snapshot.conversationHeld || mediaPhaseOf(snapshot) !== 'round')
    return false;
  if (!conversational(mediaRuntime(snapshot, nextId).position(snapshot.now)))
    return false;
  const since = snapshot.finalSegmentEndedAt ?? snapshot.round.launchedAt;
  return instantMs(snapshot.now) - instantMs(since) > HELD_ALERT_MS;
};

/**
 * The human judges the stage shows: every one on a post-round call, and
 * during the Round each whose own grants unhide it (ADR 0939), a bench
 * format's judges or a judge holding a raised hand.
 */
const seenJudgesOf = (snapshot: MediaSnapshot, nextId: () => string) =>
  snapshot.bindings.flatMap((binding) => {
    const seat = snapshot.participants.find(
      (one) => one.id === binding.roundParticipantId,
    );
    if (seat?.seat.kind !== 'judge' || seat.kind !== 'human') return [];
    return onCall(snapshot) || !seatGrants(snapshot, seat.id, nextId).hidden
      ? [{ seat, binding }]
      : [];
  });

export function projectMedia(
  snapshot: MediaSnapshot,
  ready: boolean,
  nextId: () => string,
): RoundMediaState {
  const ended = mediaEnded(snapshot) || snapshot.session.endedAt !== null;
  const state = ended
    ? 'ended'
    : ready &&
        !callOpening(snapshot) &&
        !snapshot.session.unsafeAt &&
        !snapshot.unresolved &&
        !admissionRevoked(snapshot)
      ? 'ready'
      : 'unavailable';
  const denied: RoundMediaState['grants'] = {
    publish: [],
    subscribe: false,
    hidden: false,
    capture: false,
  };
  return {
    version: 1,
    roundId: snapshot.round.id,
    state,
    mediaRoomName: snapshot.session.roomName,
    grants:
      state === 'ready' && snapshot.caller
        ? {
            ...seatGrants(snapshot, snapshot.caller.id, nextId),
            publish: [
              ...seatGrants(snapshot, snapshot.caller.id, nextId).publish,
            ],
          }
        : denied,
    peers: ended
      ? []
      : snapshot.bindings.flatMap((binding) => {
          const seat = snapshot.participants.find(
            (seat) => seat.id === binding.roundParticipantId,
          );
          // A bot is never on a post-round call.
          return seat &&
            !isJudgeSeat(seat.seat) &&
            (seat.kind === 'human' || !onCall(snapshot))
            ? [
                {
                  participantId: seat.id,
                  identity: binding.identity,
                  microphone:
                    state === 'ready' &&
                    seatGrants(snapshot, seat.id, nextId).publish.includes(
                      'microphone',
                    ),
                },
              ]
            : [];
        }),
    ...(ended || seenJudgesOf(snapshot, nextId).length === 0
      ? {}
      : {
          seenJudges: seenJudgesOf(snapshot, nextId).flatMap(
            ({ seat, binding }) => [
              {
                slot: seat.seat.slot,
                identity: binding.identity,
                microphone:
                  state === 'ready' &&
                  seatGrants(snapshot, seat.id, nextId).publish.includes(
                    'microphone',
                  ),
              },
            ],
          ),
        }),
  };
}
