'use client';

import { destinationOf } from '../../features/forms/form-state';
import {
  acceptNotice,
  acceptUnacknowledged,
  initialAcceptForm,
  type AcceptFormState,
} from '../../features/member-invitations/accept-form';
import { Announcement } from '../components/announcement/announcement';
import { Button } from '../components/button/button';
import {
  useFocusAfterAnswer,
  useFormAction,
  type FormAction,
} from '../form-action/form-action';
import { useMovedOn } from '../form-action/use-moved-on';

const ACCEPT_BUTTON = 'accept-invitation';

/**
 * A member's invitation, offered to the waiting account it is for
 * (LAUNCH-13.3). Accepting is the invitee's own act: it admits them and
 * tells the inviter who joined, so the card says so before they press it. A
 * native post moves on by a 303; a hydrated one follows the answer.
 */
export function AcceptInvitation({
  invitation,
  destination,
  action,
}: {
  readonly invitation: {
    readonly invitationId: string;
    readonly inviter: string;
  };
  /** The page's own `next`, which a refusal that ends the offer keeps. */
  readonly destination: string;
  readonly action: FormAction<AcceptFormState>;
}) {
  const [answer, post, posting] = useFormAction(
    action,
    initialAcceptForm,
    acceptUnacknowledged,
  );
  const next = destinationOf(answer);
  useMovedOn(next);
  const pending = posting || next !== undefined;
  useFocusAfterAnswer(answer, ACCEPT_BUTTON, !pending, { onlyWhenLost: true });
  const notice = acceptNotice(answer);
  return (
    <form
      action={post}
      aria-busy={pending}
      className="flex flex-col gap-3 rounded-lg border border-border-strong bg-surface-sunken px-5 py-4"
    >
      <input
        type="hidden"
        name="invitationId"
        value={invitation.invitationId}
      />
      <input type="hidden" name="next" value={destination} />
      <h2 className="text-md font-strong text-ink">
        @{invitation.inviter} invited you to Daisy
      </h2>
      <p className="text-sm leading-normal text-ink-muted">
        Accept to join now and debate them. @{invitation.inviter} will see that
        you joined.
      </p>
      <Button
        id={ACCEPT_BUTTON}
        type="submit"
        className="self-start"
        disabled={pending}
      >
        Accept and join
      </Button>
      {notice === null ? null : (
        <Announcement
          as="p"
          kind={answer.kind === 'refused' ? 'problem' : 'progress'}
          className="text-sm text-ink-muted"
        >
          {notice}
        </Announcement>
      )}
    </form>
  );
}
