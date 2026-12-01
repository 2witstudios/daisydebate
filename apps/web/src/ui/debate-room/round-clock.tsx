import {
  clockMilestone,
  clockUrgency,
  type ClockUrgency,
} from '../../features/debate-room/clock';
import { formatCountdown } from '../../lib/clock-display';
import { Announcement } from '../components/announcement/announcement';
import { cn } from '../cn';

const urgencyInk: Readonly<Record<ClockUrgency, string>> = {
  normal: 'text-ink',
  low: 'text-gold',
  critical: 'text-live',
  over: 'text-live',
};

type Clock = { readonly label: string; readonly remainingMs: number };

/**
 * A clock's marks (a minute left, 30 seconds, time), said politely and
 * naming the clock. A page whose clock comes and goes renders this itself,
 * once, so the region stays mounted while there is no clock.
 */
export function ClockMilestones({ clock }: { readonly clock: Clock | null }) {
  return (
    <Announcement as="p" kind="progress" className="sr-only">
      {clock ? clockMilestone(clock.label, clock.remainingMs) : null}
    </Announcement>
  );
}

/**
 * One running clock, as every seat in a Round sees it: the label, the time
 * left coloured by urgency, and its marks announced politely. The timer
 * itself is not live, so a screen reader is not read every second.
 */
export function RoundClock({
  label,
  remainingMs,
  className,
  size = 'large',
  milestones = true,
}: {
  readonly label: string;
  readonly remainingMs: number;
  readonly className?: string;
  readonly size?: 'large' | 'medium';
  /** False where the page renders `ClockMilestones` itself. */
  readonly milestones?: boolean;
}) {
  return (
    <>
      <div
        role="timer"
        aria-label={`${label} ${formatCountdown(remainingMs)}`}
        className={className}
      >
        <span className="text-xs font-strong tracking-wider text-ink-muted uppercase">
          {label}
        </span>
        <span
          className={cn(
            'font-display tabular-nums',
            size === 'large' ? 'text-3xl' : 'text-2xl',
            urgencyInk[clockUrgency(remainingMs)],
          )}
        >
          {formatCountdown(remainingMs)}
        </span>
      </div>
      {milestones ? <ClockMilestones clock={{ label, remainingMs }} /> : null}
    </>
  );
}
