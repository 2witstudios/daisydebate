'use client';

import { Button } from '../components/button/button';
import { startSpeechLabel } from '../../features/debate-room/vocabulary';
import type { LocalPublication } from '../../features/round-media/model/media-publication';
import { Fragment, type ReactNode } from 'react';
import { formatCountdown } from '../../lib/clock-display';
import { cn } from '../cn';
import { Icon } from '../components/icon/icon';
import type { RoundSnapshot } from './round';
import { ClockMilestones, RoundClock } from './round-clock';
import { toneInk } from './side-tone';

type Props = {
  readonly round: RoundSnapshot;
  readonly actions?: ReactNode;
};

/**
 * Where the room's actions render. Until script runs both copies render and
 * CSS shows one, so native forms work at any width; once it runs only the
 * copy the member can see renders, so no id repeats and an answer's focus
 * lands on a control that is shown (ISSUE-979).
 */
export type ActionsPlacement = 'both' | 'bar' | 'phone';

export const actionsPlacement = (
  hydrated: boolean,
  phoneLayout: boolean,
): ActionsPlacement => {
  if (!hydrated) return 'both';
  return phoneLayout ? 'phone' : 'bar';
};

/**
 * Snapshot-only previews have no command authority. The live Round page
 * supplies its canonical command forms through the actions slot.
 */
function PhaseActions({
  round,
  wide = false,
}: {
  readonly round: RoundSnapshot;
  readonly wide?: boolean;
}) {
  if (round.phase === 'prep')
    return (
      <>
        <Button
          variant="primary"
          size={wide ? 'bar' : 'room'}
          type="button"
          disabled
          className={wide ? 'flex-1 shrink-0' : 'shrink-0'}
        >
          {startSpeechLabel(round.speeches[round.liveIndex]?.name ?? 'speech')}
        </Button>
      </>
    );
  if (round.phase === 'own-speech')
    return (
      <Button
        variant="primary"
        size={wide ? 'bar' : 'room'}
        type="button"
        disabled
        className={wide ? 'flex-1 shrink-0' : 'shrink-0'}
      >
        End speech
      </Button>
    );
  return null;
}

/**
 * Tech issue during the speeches, Report a problem while the ballots are
 * written. Neither has a backend yet (DEC-100): shown, never faked.
 */
function TechIssue({
  round,
  wide = false,
}: {
  readonly round: RoundSnapshot;
  readonly wide?: boolean;
}) {
  return (
    <Button
      variant="secondary"
      size={wide ? 'bar' : 'room'}
      type="button"
      disabled
      className="shrink-0"
    >
      {round.phase === 'judging' ? 'Report a problem' : 'Tech issue'}
    </Button>
  );
}

/** Every side's prep left, your own first, until the speeches end. */
function PrepClocks({ round }: { readonly round: RoundSnapshot }) {
  const prep = round.prep;
  if (!prep || round.phase === 'judging') return null;
  const own = prep.filter((side) => side.side === round.self.side);
  const others = prep.filter((side) => side.side !== round.self.side);
  return (
    <span className="text-sm text-ink-muted tabular-nums">
      {[...own.map((side) => ({ ...side, label: 'Your' })), ...others].map(
        (side, index) => (
          <Fragment key={side.side}>
            {index > 0 ? ' · ' : null}
            <span className={cn(side.ended && 'line-through')}>
              {side.label} prep{' '}
              <strong className={toneInk[side.tone]}>
                {formatCountdown(side.remainingMs)}
              </strong>
            </span>
            {side.ended ? ' (ended)' : null}
          </Fragment>
        ),
      )}
    </span>
  );
}

const idleLabel = (round: RoundSnapshot) => {
  if (round.phase !== 'judging') return 'Live';
  return round.judge ? 'Judging' : 'Finished';
};

function MainClock({ round }: { readonly round: RoundSnapshot }) {
  const { clock } = round;
  const center =
    'flex flex-col items-center leading-tight max-compact:items-end';
  // The marks' region stays mounted while the clock comes and goes, so the
  // first mark of the next clock is said (LAUNCH-12.4).
  return (
    <>
      {clock ? (
        <>
          <RoundClock
            label={clock.label}
            remainingMs={clock.remainingMs}
            className={center}
            milestones={false}
          />
          {clock.note ? (
            <p className="text-xs text-ink-muted">{clock.note}</p>
          ) : null}
        </>
      ) : (
        <div className={center}>
          <span className="text-xs font-strong tracking-wider text-ink-muted uppercase">
            {idleLabel(round)}
          </span>
        </div>
      )}
      <ClockMilestones clock={clock} />
    </>
  );
}

const micState: Record<
  Exclude<LocalPublication, null>,
  readonly [label: string, tinted: boolean]
> = {
  published: ['Mic live', true],
  muted: ['Mic muted', false],
  ill: ['Mic reconnecting', false],
  disconnected: ['Mic not connected', false],
  absent: ['Mic not captured', false],
};

/**
 * Three columns: the mic the server controls and both prep clocks; the
 * clock; the phase action and Tech issue. No Mute.
 */
export function RoundControls({
  round,
  actions,
  publication = null,
  placement = 'both',
}: Props & {
  /** This device's actual microphone; null until a media session reports. */
  readonly publication?: LocalPublication;
  readonly placement?: ActionsPlacement;
}) {
  // Before a client media session reports, the seat's server grant is all
  // that is known: the label keeps carrying that phase-derived permission,
  // not capture health. A released connection matters only to a seat whose
  // turn it is; a seat without the floor has no microphone to lose.
  const released = publication === 'ill' || publication === 'disconnected';
  const shown = released && !round.micLive ? null : publication;
  const micLabel =
    shown === null
      ? round.micLive
        ? ('Mic permitted' as const)
        : ('Mic closed' as const)
      : micState[shown][0];
  const micTinted = shown === null ? false : micState[shown][1];
  return (
    <nav
      aria-label="Round controls"
      className="room-controls min-w-0 flex-1 max-compact:flex-none"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-round px-3 py-1 text-sm font-strong',
            micTinted
              ? 'bg-live-soft text-live'
              : 'bg-surface-raised text-ink-muted',
          )}
        >
          <Icon name="mic" size={14} />
          {micLabel}
        </span>
        <PrepClocks round={round} />
      </div>
      <MainClock round={round} />
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 max-compact:hidden">
        {placement === 'phone' ? null : (
          <>
            {actions ?? <PhaseActions round={round} />}
            <TechIssue round={round} />
          </>
        )}
      </div>
    </nav>
  );
}

/** A phone's actions, above its round tabs. */
export function PhoneActions({
  placement = 'both',
  ...props
}: Props & { readonly placement?: ActionsPlacement }) {
  if (placement === 'bar') return null;
  return (
    <div className="flex shrink-0 flex-wrap gap-2 border-t border-border bg-surface-raised px-4 py-2 compact:hidden">
      <TechIssue round={props.round} wide />
      {props.actions ?? <PhaseActions round={props.round} wide />}
    </div>
  );
}
