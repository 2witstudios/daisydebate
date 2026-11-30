import Link from 'next/link';
import { buttonClass } from '../components/button/button-class';
import { OnboardingFrame } from '../onboarding/frame/frame';

export type InvitationLandingProps = {
  /** Who invited the holder of this link, while it can be accepted. */
  readonly inviter: string | null;
  /** The visitor already has full access: nothing to accept. */
  readonly member: boolean;
};

const primary = buttonClass('primary');

/**
 * Where a member's shared link lands (LAUNCH-13). It names who invited you
 * and sends you on to sign up; accepting happens once your account is set
 * up, so the link alone admits no one.
 */
export function InvitationLanding({ inviter, member }: InvitationLandingProps) {
  return (
    <OnboardingFrame step={null} titleId="invitation-title">
      <div className="flex flex-col gap-3">
        <h1
          id="invitation-title"
          className="font-display text-3xl font-semibold text-ink"
        >
          {inviter === null
            ? 'This invitation has ended'
            : `@${inviter} invited you to debate on Daisy`}
        </h1>
        <p className="max-w-reading text-md text-ink-muted">
          {inviter === null
            ? 'The link was used, withdrawn or has expired. Ask the member who sent it for a new one.'
            : member
              ? 'You are already on Daisy, so there is nothing to accept. Find them on their profile.'
              : 'Daisy is open by invitation. Sign in with your email, finish the age and Terms steps, then accept the invitation to debate them.'}
        </p>
      </div>
      {inviter === null ? (
        <Link className={`${primary} self-start`} href="/">
          Go to Daisy
        </Link>
      ) : member ? (
        <Link
          className={`${primary} self-start`}
          href={`/profile/${encodeURIComponent(inviter)}`}
        >
          See @{inviter}
        </Link>
      ) : (
        <Link className={`${primary} self-start`} href="/beta">
          Accept the invitation
        </Link>
      )}
    </OnboardingFrame>
  );
}
