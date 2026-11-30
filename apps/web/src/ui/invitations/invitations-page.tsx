import Link from 'next/link';
import {
  memberInvitationAllowance,
  type MemberInvitationChannel,
  type MemberInvitationStatus,
} from '@daisy/protocol/member-invitation';
import { invitationStatusWords } from '../../features/member-invitations/invite-form';
import type { InviteFormState } from '../../features/member-invitations/invite-form';
import { Button } from '../components/button/button';
import { PageHeader } from '../components/page-header/page-header';
import type { FormAction } from '../form-action/form-action';
import { InviteSomeone } from './invite-someone';

export type InvitationsPageEntry = {
  readonly id: string;
  readonly channel: MemberInvitationChannel;
  readonly email: string | null;
  readonly status: MemberInvitationStatus;
  readonly member: string | null;
  readonly reachedFirstRound: boolean;
};

/**
 * A member's invitations (LAUNCH-13): places left, invite someone, and each
 * invitation with who joined from it. A joined member's profile is where to
 * challenge them to a first Round.
 */
export function InvitationsPage({
  placesLeft,
  emailOffered,
  invitations,
  inviteAction,
  withdrawAction,
}: {
  readonly placesLeft: number;
  readonly emailOffered: boolean;
  readonly invitations: readonly InvitationsPageEntry[];
  readonly inviteAction: FormAction<InviteFormState>;
  readonly withdrawAction: (form: FormData) => Promise<void>;
}) {
  return (
    <div className="flex max-w-reading flex-col gap-6">
      <PageHeader
        title="Invite people"
        lede="Daisy is open by invitation. Bring in the people you want to debate."
      />
      <section aria-labelledby="invite-someone" className="flex flex-col gap-3">
        <h2 id="invite-someone" className="text-lg font-strong text-ink">
          {placesLeft === 1
            ? 'You can invite 1 more person'
            : `You can invite ${placesLeft} more people`}
        </h2>
        <p className="text-sm text-ink-muted">
          You hold up to {memberInvitationAllowance} invitations at a time. One
          comes back when someone you invited plays their first round, or when
          an invitation ends.
          {emailOffered
            ? ''
            : ' Create a link and share it yourself: Daisy does not send invitation emails for members under 18.'}
        </p>
        {placesLeft > 0 ? (
          <InviteSomeone action={inviteAction} emailOffered={emailOffered} />
        ) : null}
      </section>
      <section
        aria-labelledby="your-invitations"
        className="flex flex-col gap-3"
      >
        <h2 id="your-invitations" className="text-lg font-strong text-ink">
          Your invitations
        </h2>
        {invitations.length === 0 ? (
          <p className="text-sm text-ink-muted">
            You have not invited anyone yet.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {invitations.map((invitation) => (
              <li
                key={invitation.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-4 py-3"
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-base wrap-anywhere text-ink">
                    {invitation.channel === 'link'
                      ? 'One-person link'
                      : (invitation.email ?? 'Email invitation')}
                  </span>
                  <span className="text-sm text-ink-muted">
                    {invitationStatusWords(
                      invitation.status,
                      invitation.member,
                      invitation.reachedFirstRound,
                    )}
                  </span>
                </span>
                {invitation.status === 'pending' ? (
                  <form action={withdrawAction}>
                    <input
                      type="hidden"
                      name="invitationId"
                      value={invitation.id}
                    />
                    <Button variant="ghost" type="submit">
                      Withdraw
                    </Button>
                  </form>
                ) : invitation.status === 'accepted' && invitation.member ? (
                  <Link
                    className="text-sm"
                    href={`/profile/${encodeURIComponent(invitation.member)}`}
                  >
                    Challenge @{invitation.member}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
