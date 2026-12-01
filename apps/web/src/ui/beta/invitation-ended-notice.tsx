'use client';

import { useRef } from 'react';
import { Announcement } from '../components/announcement/announcement';
import { useFocusOnArrival } from '../edge/use-focus';

/**
 * Says on /beta that the invitation a refused Accept was for has ended,
 * naming no one (ISSUE-1585). The Accept button it replaces held focus, so
 * the notice takes it on arrival: a status region that mounts already
 * holding its words is not reliably read, a focused one is.
 */
export function InvitationEndedNotice() {
  const notice = useRef<HTMLParagraphElement>(null);
  useFocusOnArrival(notice);
  return (
    <Announcement
      ref={notice}
      tabIndex={-1}
      as="p"
      kind="progress"
      className="rounded-lg border border-border-strong bg-surface-sunken px-5 py-4 text-sm text-ink-muted"
    >
      That invitation has ended, so it can no longer be accepted. You are still
      on the list.
    </Announcement>
  );
}
