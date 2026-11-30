import Link from 'next/link';
import { destinationHref } from '../../features/destinations/destinations';
import { cn } from '../cn';
import type { AcceptFormState } from '../../features/member-invitations/accept-form';
import type { FormAction } from '../form-action/form-action';
import { AcceptInvitation } from '../invitations/accept-invitation';
import { InvitationEndedNotice } from './invitation-ended-notice';
import { OnboardingFrame } from '../onboarding/frame/frame';
import {
  AccountExit,
  accountExitLink as link,
} from '../onboarding/account-exit/account-exit';

export type BetaWaitingProps = {
  readonly username: string;
  /**
   * `pending` waits for approval; `revoked` access was paused;
   * `age-required` has no durable age record yet (members are 13+).
   */
  readonly reason: 'pending' | 'revoked' | 'age-required';
  /** The age step, which returns here once answered. */
  readonly ageHref: string;
  /** Back from a sign-out that did not happen (ISSUE-691). */
  readonly signOutFailed?: boolean;
  /** A member's invitation this waiting account can accept (LAUNCH-13.3). */
  readonly invitation?: {
    readonly invitationId: string;
    readonly inviter: string;
  } | null;
  readonly acceptAction?: FormAction<AcceptFormState>;
  /** Clubs are released to this account: a coach can start one and be let in by paying (ADR 0974). */
  readonly clubs?: boolean;
  /** The page's validated `next`, kept through an Accept that is refused. */
  readonly destination?: string;
  /**
   * An Accept here was refused and nothing else is offered: the card went
   * away, so the page says why, naming no one (ISSUE-1585).
   */
  readonly invitationEnded?: boolean;
  /**
   * This account came here from a club seat invitation's link: a club seat
   * does not admit an account through the invite gate, so the page says the
   * seat waits until it is admitted (ISSUE-1580).
   */
  readonly clubInvitationWaiting?: boolean;
};

const marker =
  'flex size-8 shrink-0 items-center justify-center rounded-round text-sm font-strong';

/** Where a waiting account stands: set up, waiting, then in. */
const progress = [
  ['Account ready', 'Your username is claimed.', 'Done'],
  ['Waiting for approval', 'Nothing to do. Your place is saved.', 'Now'],
  ['You are in', 'We email you, then the lobby is yours.', 'Next'],
] as const;

const whileYouWait = [
  ['Watch a debate', 'See how a round plays out.', destinationHref('watch')],
  [
    'See the leaderboard',
    'Look at the ladders you will climb.',
    destinationHref('leaderboard'),
  ],
] as const;

/** A team's organizer waiting here can start a club; its paid seats let them in (ADR 0974). */
const yourClubs = [
  'Running a team?',
  'Start a club. Paying for its seats lets you in.',
  '/clubs',
] as const;

/** The pending account's status: a three-step line and things to do meanwhile. */
function WaitingStatus({ clubs }: { readonly clubs: boolean }) {
  return (
    <>
      <ol className="grid grid-cols-3 gap-4 rounded-lg bg-surface-sunken px-5 py-4 max-narrow:grid-cols-1">
        {progress.map(([title, detail, state], index) => (
          <li key={title} className="flex gap-3">
            <span
              className={cn(
                marker,
                index === 0 && 'bg-accent text-accent-ink',
                index === 1 && 'bg-yolk text-stage-accent-ink',
                index === 2 && 'border border-border-strong text-ink-muted',
              )}
            >
              {index + 1}
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-md font-strong text-ink">{title}</span>
              <span className="text-sm leading-normal text-ink-muted">
                {detail}
              </span>
              <span className="text-xs font-strong tracking-widest text-ink-muted uppercase">
                {state}
              </span>
            </div>
          </li>
        ))}
      </ol>
      <div className="flex flex-col gap-2">
        <h2 className="text-xs font-strong tracking-widest text-ink-muted uppercase">
          While you wait
        </h2>
        <div className="grid grid-cols-2 gap-3 max-narrow:grid-cols-1">
          {[...whileYouWait, ...(clubs ? [yourClubs] : [])].map(
            ([title, detail, href]) => (
              <Link
                key={title}
                href={href}
                className="flex flex-col gap-1 rounded-lg border border-border px-4 py-3 no-underline hover:bg-surface-sunken hover:no-underline"
              >
                <span className="text-md font-strong text-ink">{title}</span>
                <span className="text-sm text-ink-muted">{detail}</span>
              </Link>
            ),
          )}
        </div>
      </div>
    </>
  );
}

/**
 * The beta waiting page (ADR 0075): an account that finished sign-up and
 * waits for an operator. Plain markup, so it works before hydration: it
 * signs out in place, and the account's settings (export, deletion) stay one
 * link away.
 */
export function BetaWaiting({
  username,
  reason,
  ageHref,
  signOutFailed = false,
  invitation = null,
  acceptAction,
  clubs = false,
  invitationEnded = false,
  clubInvitationWaiting = false,
  destination = '/lobby',
}: BetaWaitingProps) {
  const paused = reason === 'revoked';
  if (reason === 'age-required')
    return (
      <OnboardingFrame step={null} titleId="beta-waiting-title">
        <div className="flex flex-col gap-4">
          <h1
            id="beta-waiting-title"
            className="font-display text-3xl font-semibold text-ink"
          >
            One more step, @{username}
          </h1>
          <p className="text-md text-ink-muted">
            Daisy is for people 13 and older. Tell us your birth month and year
            to continue.
          </p>
        </div>
        <AccountExit failed={signOutFailed} returnTo="/beta">
          <Link className={link} href={ageHref}>
            Add your age
          </Link>
        </AccountExit>
      </OnboardingFrame>
    );
  return (
    <OnboardingFrame step={null} titleId="beta-waiting-title">
      <div className="flex flex-col gap-3">
        <h1
          id="beta-waiting-title"
          className="font-display text-3xl font-semibold text-ink"
        >
          {paused
            ? 'Your beta access is paused'
            : `You're on the list, @${username}`}
        </h1>
        <p className="max-w-reading text-md text-ink-muted">
          {paused
            ? 'Your account is safe, but it cannot join debates right now. We will email you if that changes.'
            : 'Daisy is in a private beta. Your account is set up, and we will email you as soon as you are in.'}
        </p>
      </div>
      {invitation && acceptAction ? (
        <AcceptInvitation
          // A new offer starts afresh: an earlier refusal never sits under it.
          key={invitation.invitationId}
          invitation={invitation}
          destination={destination}
          action={acceptAction}
        />
      ) : invitationEnded ? (
        <InvitationEndedNotice />
      ) : null}
      {clubInvitationWaiting && !paused ? (
        <p className="rounded-lg border border-border-strong bg-surface-sunken px-5 py-4 text-sm leading-normal text-ink-muted">
          You followed a club invitation. A club seat cannot let an account into
          the beta, so you can accept it only once Daisy lets you in, and only
          while the invitation is still open: open the club’s email link again
          then.
        </p>
      ) : null}
      {paused ? (
        <Link className={`${link} self-start`} href="/leaderboard">
          See the leaderboard
        </Link>
      ) : (
        <WaitingStatus clubs={clubs} />
      )}
      <div className="mt-auto border-t border-border pt-4">
        <AccountExit failed={signOutFailed} returnTo="/beta">
          {null}
        </AccountExit>
      </div>
    </OnboardingFrame>
  );
}
