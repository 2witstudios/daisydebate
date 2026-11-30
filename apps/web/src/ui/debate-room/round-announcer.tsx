'use client';

import { useMemo, useRef } from 'react';
import { useAnswer } from '../edge/use-answer';
import { Announcement } from '../components/announcement/announcement';
import type { LocalPublication } from '../../features/round-media/model/media-publication';
import type { RoundSnapshot } from './round';
import {
  microphoneLeftToStatusLine,
  spokenChange,
  spokenFloor,
  spokenFloorKey,
  type SpokenFloor,
} from './spoken-floor';

export const ROUND_ANNOUNCER_ID = 'round-announcer';

/**
 * The room's one voice for the Round moving (LAUNCH-12.2, LAUNCH-12.3): a
 * persistent, visually hidden polite region, empty on the first render, that
 * says each change of stage, floor, interjection, called prep or this seat's
 * microphone once. It never moves focus. Time passing is the clock's own
 * marks (`RoundClock`), never this region.
 */
export function RoundAnnouncer({
  round,
  publication,
}: {
  readonly round: RoundSnapshot;
  /** This device's actual microphone, as the controls read it. */
  readonly publication: LocalPublication;
}) {
  const floor = useMemo(
    () => spokenFloor(round, publication),
    [round, publication],
  );
  const region = useRef<HTMLParagraphElement>(null);
  const heard = useRef<SpokenFloor>(floor);
  useAnswer(spokenFloorKey(floor), () => {
    const sentence = spokenChange(heard.current, floor);
    const silenced = microphoneLeftToStatusLine(heard.current, floor);
    heard.current = floor;
    if (!region.current) return;
    if (sentence !== null) region.current.textContent = sentence;
    // A loss the status line says leaves no stale word here: emptying the
    // region says nothing, and "live" is no longer true (ISSUE-1586).
    else if (silenced) region.current.textContent = '';
  });
  return (
    <Announcement
      as="p"
      kind="progress"
      ref={region}
      id={ROUND_ANNOUNCER_ID}
      className="sr-only"
    />
  );
}
