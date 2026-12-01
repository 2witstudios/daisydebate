'use client';
import { Fragment, useCallback } from 'react';
import { isJudgeSeat } from '@daisy/protocol/seats';
import { type RoundView } from '@daisy/protocol/round-view';
import { type RoundMediaState } from '@daisy/protocol/round-media';
import type { TrackHandle } from '../../features/round-media/adapters/livekit-room';
import type {
  ObservedPeer,
  ObservedTrack,
} from '../../features/round-media/model/media-state';
import type { MediaConnectionLabel } from '../../features/round-media/model/media-status';
import { seatMicrophoneCaption } from '../../features/round-media/model/seat-caption';
import { BotPortrait } from '../components/bot-portrait/bot-portrait';
import { portraitLook } from '../components/bot-portrait/looks';
import { floorHoldersAt } from '../debate-room/live-round';

function TrackElement({
  observed,
  handle,
}: {
  readonly observed: ObservedTrack;
  readonly handle: TrackHandle;
}) {
  const mediaTrack = handle.track;
  // The element holds the track while both are on the page: a new track is a
  // new ref callback, so React detaches the old one and attaches the new.
  const element = useCallback(
    (node: (HTMLVideoElement & HTMLAudioElement) | null) => {
      if (!node) return;
      mediaTrack.attach(node);
      return () => {
        mediaTrack.detach(node);
        node.srcObject = null;
      };
    },
    [mediaTrack],
  );
  return observed.source === 'camera' ? (
    <video
      ref={element}
      autoPlay
      playsInline
      muted={observed.local}
      className="h-full w-full object-cover"
      aria-label={observed.local ? 'Your camera' : 'Participant camera'}
    />
  ) : (
    <audio ref={element} autoPlay aria-label="Participant audio" />
  );
}

/** Named debaters become tiles; a judge has one, unnamed, only while seen: a post-round call, a bench, a raised hand. */
export function MediaStage({
  view,
  connection,
  media,
  microphoneConfirmed,
  tracks,
  handles,
  ownIdentity,
  ownMuted,
  remotePeers,
  nowMs,
}: {
  readonly view: RoundView;
  /** The Round's clock now: who the view says holds the floor at this instant. */
  readonly nowMs: number;
  readonly connection: MediaConnectionLabel;
  readonly media: RoundMediaState | null;
  /** False from a supersession until the next answer is applied. */
  readonly microphoneConfirmed: boolean;
  /** What the model says is there. Every decision on this stage reads these. */
  readonly tracks: readonly ObservedTrack[];
  /** How to attach what the model says is there, and nothing more. */
  readonly handles: readonly TrackHandle[];
  /** The signed-in member's own media identity, or null for a viewer. */
  readonly ownIdentity: string | null;
  /** My own deliberate mute choice; presence remains separately observed. */
  readonly ownMuted: boolean;
  /** Peers the media room observes now; a grant never implies presence. */
  readonly remotePeers: readonly ObservedPeer[];
}) {
  const attached = (observed: ObservedTrack) => {
    const handle = handles.find(
      (candidate) =>
        candidate.identity === observed.identity &&
        candidate.source === observed.source,
    );
    return handle ? <TrackElement observed={observed} handle={handle} /> : null;
  };
  const holders = floorHoldersAt(view, nowMs);
  return (
    <div
      data-room-media="grid"
      className="grid min-w-0 grid-cols-2 gap-2 bg-surface-sunken p-3"
      aria-label="Round participants"
    >
      {view.participants
        .filter((seat) => !isJudgeSeat(seat.seat) && 'id' in seat)
        .map((seat) => {
          if (!('id' in seat)) return null;
          const peer = media?.peers.find(
            (peer) => peer.participantId === seat.id,
          );
          const identity = peer?.identity;
          const mediaTracks = tracks.filter(
            (track) => track.identity === identity,
          );
          const camera = mediaTracks.find(
            (track) => track.source === 'camera' && !track.muted,
          );
          const microphoneTrack = mediaTracks.find(
            (track) => track.source === 'microphone',
          );
          const mine = identity === ownIdentity;
          // A bot with a shipped character is drawn, its mouth moving while
          // its microphone is heard speaking; the caption names the seat.
          const look = seat.kind === 'bot' ? portraitLook(seat.label) : null;
          return (
            <figure
              key={seat.id}
              data-room-media="tile"
              className="relative m-0 flex aspect-video min-w-0 items-center justify-center overflow-hidden rounded-xl bg-surface-stage text-stage-ink"
            >
              {(camera && seat.kind === 'human' && attached(camera)) ||
                (look ? (
                  <BotPortrait
                    id={seat.id}
                    look={look}
                    speaking={
                      microphoneTrack !== undefined &&
                      !microphoneTrack.muted &&
                      microphoneTrack.speaking
                    }
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="flex size-12 items-center justify-center rounded-round bg-hue-sky text-lg font-strong"
                  >
                    {seat.label.slice(0, 2)}
                  </span>
                ))}
              <figcaption className="absolute right-2 bottom-1 left-2 truncate bg-scrim/60 px-1 text-sm">
                {seat.label}
                {seat.kind === 'bot' ? ' · AI' : ''}
                <span className="block text-xs">
                  {seatMicrophoneCaption({
                    connection,
                    confirmed: microphoneConfirmed,
                    track: microphoneTrack,
                    mine,
                    ownMuted,
                    granted: peer?.microphone,
                    remote:
                      identity === undefined
                        ? null
                        : remotePeers.find(
                            (remote) => remote.identity === identity,
                          ),
                    holdsFloor: holders.includes(seat.id),
                  })}
                </span>
              </figcaption>
              {mediaTracks
                .filter(
                  (track) =>
                    track.source === 'microphone' &&
                    !track.local &&
                    !track.muted,
                )
                .map((track) => (
                  <Fragment key={track.identity}>{attached(track)}</Fragment>
                ))}
            </figure>
          );
        })}
      {/* A judge is seen by seat and never by name: on a post-round call (ADR 0127), and on a bench or holding a hand (ADR 0939). */}
      {(media?.seenJudges ?? []).map((judge) => {
        const mediaTracks = tracks.filter(
          (track) => track.identity === judge.identity,
        );
        const camera = mediaTracks.find(
          (track) => track.source === 'camera' && !track.muted,
        );
        const mine = judge.identity === ownIdentity;
        return (
          <figure
            key={judge.identity}
            data-room-media="tile"
            className="relative m-0 flex aspect-video min-w-0 items-center justify-center overflow-hidden rounded-xl bg-surface-stage text-stage-ink"
          >
            {(camera && attached(camera)) || (
              <span
                aria-hidden="true"
                className="flex size-12 items-center justify-center rounded-round bg-butter text-lg font-strong text-forest"
              >
                J
              </span>
            )}
            <figcaption className="absolute right-2 bottom-1 left-2 truncate bg-scrim/60 px-1 text-sm">
              {mine ? 'You · Judge' : 'Judge'}
              <span className="block text-xs">
                {seatMicrophoneCaption({
                  connection,
                  confirmed: microphoneConfirmed,
                  track: mediaTracks.find(
                    (track) => track.source === 'microphone',
                  ),
                  mine,
                  ownMuted,
                  granted: judge.microphone,
                  remote: remotePeers.find(
                    (remote) => remote.identity === judge.identity,
                  ),
                })}
              </span>
            </figcaption>
            {mediaTracks
              .filter(
                (track) =>
                  track.source === 'microphone' && !track.local && !track.muted,
              )
              .map((track) => (
                <Fragment key={track.identity}>{attached(track)}</Fragment>
              ))}
          </figure>
        );
      })}
    </div>
  );
}
