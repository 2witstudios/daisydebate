import Link from 'next/link';
import type { ReactNode } from 'react';
import type { SeatKind } from '@daisy/protocol/seats';
import type { NextStep } from '../../../features/home/next-step';
import { openRoomHref } from '../../../features/play/options';
import { assertNever } from '@daisy/protocol/assert-never';
import {
  activeRoomDotClass,
  activeRoomPhaseLabel,
} from '../../active-room/your-room';
import { cn } from '../../cn';
import { buttonClass } from '../../components/button/button-class';
import { HeroPhoto } from '../hero-banner/hero-photo';
import { MediaPageLink } from '../../round-media/media-page-link';
import { recordResults } from '../../profile/record-result';

const primaryClass = `${buttonClass('primary')} no-underline hover:no-underline`;
const secondaryClass = `${buttonClass('on-media')} no-underline hover:no-underline`;
const eyebrowClass =
  'flex items-center gap-2 text-sm font-heavy tracking-wider text-ink-on-media/85 uppercase text-shadow-hero-sub';
const headlineClass =
  'font-display text-3xl font-bold text-balance text-shadow-hero-headline max-compact:text-2xl';

/** What an invitation asks the member to do in the Room, by the seat it holds. */
const invitedTo: Readonly<Record<SeatKind, string>> = {
  side: 'debate',
  speaker: 'debate',
  judge: 'judge',
  moderator: 'moderate',
};

type HeroCopy = {
  readonly eyebrow: ReactNode;
  readonly headline: string;
  readonly primary: ReactNode;
  readonly secondary: ReactNode;
};

const lobbyLink = (href: string, label: string, className: string) => (
  <Link href={href} className={className}>
    {label}
  </Link>
);

const newRoomLink = (
  <Link href={openRoomHref} className={secondaryClass}>
    New room
  </Link>
);

/** The hero's words and actions for each next step. */
function heroCopy(
  step: NextStep,
  username: string,
  lobbyHref: string,
): HeroCopy {
  switch (step.kind) {
    case 'room':
      return {
        eyebrow: (
          <>
            <span
              className={activeRoomDotClass(step.room.phase)}
              aria-hidden="true"
            />
            You&rsquo;re in a room · {activeRoomPhaseLabel(step.room.phase)}
          </>
        ),
        headline: step.room.title,
        primary: (
          <MediaPageLink href={step.room.href} className={primaryClass}>
            Return to room
          </MediaPageLink>
        ),
        secondary: lobbyLink(lobbyHref, 'Lobby', secondaryClass),
      };
    case 'invitation':
      return {
        eyebrow: `@${step.invitation.inviter} invited you to ${invitedTo[step.invitation.seat]}`,
        headline: step.invitation.title,
        primary: (
          <MediaPageLink
            href={`/rooms/${step.invitation.roomId}`}
            className={primaryClass}
          >
            Go to the room
          </MediaPageLink>
        ),
        secondary: lobbyLink(lobbyHref, 'Lobby', secondaryClass),
      };
    case 'result':
      return {
        eyebrow: `Your last round · ${recordResults[step.round.result].label}`,
        headline:
          step.round.resolution ?? 'Ended before a resolution was chosen',
        primary: (
          <MediaPageLink
            href={`/rounds/${step.round.roundId}`}
            className={primaryClass}
          >
            See the result
          </MediaPageLink>
        ),
        secondary: lobbyLink(lobbyHref, 'Go to the Lobby', secondaryClass),
      };
    case 'first-round':
      return {
        eyebrow:
          step.inviter === null
            ? null
            : `@${step.inviter} invited you to Daisy`,
        headline: `Welcome to Daisy, ${username}`,
        primary: lobbyLink(lobbyHref, 'Find your first round', primaryClass),
        secondary: newRoomLink,
      };
    case 'lobby':
      return {
        eyebrow: null,
        headline: `Welcome back, ${username}`,
        primary: lobbyLink(lobbyHref, 'Go to the Lobby', primaryClass),
        secondary: newRoomLink,
      };
    default:
      return assertNever(step);
  }
}

/**
 * A member's Home hero: their next step (LAUNCH-14), over the Home
 * photograph the visitor hero shows. Visitors get the waitlist hero
 * instead. On a phone the menu is the way into the Lobby, so the hero, and
 * the line under it, stay only while the step is more than that.
 */
export function MemberHero({
  username,
  step,
  lobbyHref,
  footnote = null,
}: {
  readonly username: string;
  readonly step: NextStep;
  /** The Lobby, opened on the member's own standing lobby when there is one. */
  readonly lobbyHref: string;
  /** One line under the hero (the trial line); a phone shows it only with the hero. */
  readonly footnote?: ReactNode;
}) {
  const copy = heroCopy(step, username, lobbyHref);
  const plain = step.kind === 'lobby';
  const hero = (
    <section
      className={cn(
        'relative isolate flex min-h-hero-min items-end overflow-hidden rounded-xl p-10 text-ink-on-media max-tiles:min-h-hero-min-compact max-tiles:p-6 max-tiny:min-h-hero-min-tiny max-tiny:p-5',
        plain ? 'max-narrow:hidden' : '',
      )}
    >
      <HeroPhoto />
      <div className="relative flex max-w-hero-content flex-col items-start gap-5">
        {copy.eyebrow === null ? (
          <h1 className={headlineClass}>{copy.headline}</h1>
        ) : (
          <div className="flex flex-col gap-2">
            <p className={eyebrowClass}>{copy.eyebrow}</p>
            <h1 className={headlineClass}>{copy.headline}</h1>
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          {copy.primary}
          {copy.secondary}
        </div>
      </div>
    </section>
  );
  const below =
    footnote === null ? null : (
      <div className={cn('empty:hidden', plain && 'max-narrow:hidden')}>
        {footnote}
      </div>
    );
  if (!plain)
    return (
      <>
        {hero}
        {below}
      </>
    );
  return (
    <>
      {/* The hero holds the page's heading, so a phone keeps one of its own. */}
      <h1 className="sr-only hidden max-narrow:block">{copy.headline}</h1>
      {hero}
      {below}
    </>
  );
}
