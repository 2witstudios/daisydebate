import type { LocalPublication } from '../../features/round-media/model/media-publication';

/**
 * This seat's microphone as the room states it, shown on the controls and
 * said by the room's announcer alike: the server's grant until this device's
 * media session reports, then what the microphone is actually doing. A
 * released connection or a missing track matters only to a seat whose turn
 * it is; a seat without the floor has no microphone to lose (ISSUE-881).
 */
export type SeatMicrophone =
  'permitted' | 'closed' | Exclude<LocalPublication, null>;

export function seatMicrophone(
  micLive: boolean,
  publication: LocalPublication,
): SeatMicrophone {
  // Off the floor, a connection lost or a track not yet taken down is no
  // microphone lost: the seat's microphone is simply closed.
  const offFloorNoise =
    publication === 'ill' ||
    publication === 'disconnected' ||
    publication === 'absent';
  const shown = offFloorNoise && !micLive ? null : publication;
  if (shown === null) return micLive ? 'permitted' : 'closed';
  return shown;
}

/** The chip's words, and whether it is tinted as heard. */
export const microphoneChip: Readonly<
  Record<SeatMicrophone, readonly [label: string, tinted: boolean]>
> = {
  permitted: ['Mic permitted', false],
  closed: ['Mic closed', false],
  published: ['Mic live', true],
  muted: ['Mic muted', false],
  ill: ['Mic reconnecting', false],
  disconnected: ['Mic not connected', false],
  absent: ['Mic not captured', false],
};

/**
 * What the announcer says of it. "Live" only once the microphone is
 * publishing: a grant alone says the seat may speak, not that it is heard.
 */
export const microphoneSaid: Readonly<Record<SeatMicrophone, string>> = {
  permitted: 'Your microphone is permitted; it is not yet heard.',
  closed: 'Your microphone is closed.',
  published: 'Your microphone is live.',
  muted: 'Your microphone is muted.',
  ill: 'Your microphone is reconnecting.',
  disconnected: 'Your microphone is not connected.',
  absent: 'Your microphone is not captured.',
};

/** A microphone the seat may speak into, which a new stage names. */
export const microphoneOpen = (microphone: SeatMicrophone): boolean =>
  microphone === 'permitted' || microphone === 'published';
