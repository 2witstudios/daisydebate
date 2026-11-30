'use client';

import { Announcement } from '../components/announcement/announcement';
import { Button } from '../components/button/button';
import { useFormAction, type FormAction } from '../form-action/form-action';
import {
  initialInviteForm,
  inviteUnavailable,
  type InviteFormState,
} from '../../features/member-invitations/invite-form';

/** The seat kinds a Room's newcomer can be invited to. */
export type InviteRoom = {
  readonly roomId: string;
  /** A debater's seat in this Room: a side's, or an unsided format's speaker seat. */
  readonly competitor: 'side' | 'speaker';
};

const field =
  'rounded-md border border-border bg-surface px-3 py-2 text-base text-ink';

/**
 * Invite one person who is not on Daisy yet (LAUNCH-13.1): by email, which
 * Daisy sends, or as a link the member shares. From a Room, it also names
 * the seat kind they are invited to. Works before hydration: each button
 * posts the form with its own channel.
 */
export function InviteSomeone({
  action,
  room = null,
  emailOffered = true,
}: {
  readonly action: FormAction<InviteFormState>;
  readonly room?: InviteRoom | null;
  /** False for a member under 18, who shares links only (DEC-560). */
  readonly emailOffered?: boolean;
}) {
  const [answer, post, pending] = useFormAction(
    action,
    initialInviteForm,
    inviteUnavailable,
  );
  const email =
    answer.kind === 'refused' || answer.kind === 'unavailable'
      ? answer.email
      : '';
  return (
    <form action={post} className="flex flex-col gap-3">
      {room ? (
        <>
          <input type="hidden" name="roomId" value={room.roomId} />
          <fieldset className="flex items-center gap-3 text-sm text-ink">
            <legend className="sr-only">Invite as</legend>
            <label className="flex items-center gap-1">
              <input
                type="radio"
                name="seat"
                value={room.competitor}
                defaultChecked
              />
              Debater
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name="seat" value="judge" />
              Judge
            </label>
          </fieldset>
        </>
      ) : null}
      {emailOffered ? (
        <label className="flex flex-col gap-1 text-sm text-ink-muted">
          Their email
          <input
            name="email"
            type="email"
            maxLength={320}
            autoComplete="off"
            defaultValue={email}
            key={email}
            className={field}
          />
        </label>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {emailOffered ? (
          <Button type="submit" name="channel" value="email" disabled={pending}>
            Email the invitation
          </Button>
        ) : null}
        <Button
          variant="secondary"
          type="submit"
          name="channel"
          value="link"
          disabled={pending}
        >
          Create a one-person link
        </Button>
      </div>
      {answer.kind === 'idle' ? null : (
        <Announcement as="p" kind="progress" className="text-sm text-ink-muted">
          {answer.notice}
        </Announcement>
      )}
      {answer.kind === 'link' ? (
        <label className="flex flex-col gap-1 text-sm text-ink-muted">
          Invitation link
          <input
            readOnly
            value={answer.link}
            className={`${field} font-mono`}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      ) : null}
    </form>
  );
}
