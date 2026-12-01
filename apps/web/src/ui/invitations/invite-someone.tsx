'use client';

import { Announcement } from '../components/announcement/announcement';
import { Button } from '../components/button/button';
import {
  useFocusAfterAnswer,
  useFormAction,
  type FormAction,
} from '../form-action/form-action';
import {
  initialInviteForm,
  inviteUnacknowledged,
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

/** Ids unique to the page the form is on: one per Room dialog, one on /invitations. */
const emailField = (room: InviteRoom | null) =>
  `invite-email-${room?.roomId ?? 'page'}`;
const linkField = (room: InviteRoom | null) =>
  `invite-link-${room?.roomId ?? 'page'}`;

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
    inviteUnacknowledged,
  );
  const kept =
    answer.kind === 'refused' || answer.kind === 'unacknowledged'
      ? answer
      : null;
  const email = kept?.email ?? '';
  const seat = room
    ? kept?.seat === 'judge'
      ? 'judge'
      : room.competitor
    : null;
  // Focus goes where the answer asks for the next step: the link to copy, or
  // the address field; in a Room's dialog only when it was lost.
  useFocusAfterAnswer(
    answer,
    answer.kind === 'link' ? linkField(room) : emailField(room),
    !pending,
    { onlyWhenLost: room !== null },
  );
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
                defaultChecked={seat === room.competitor}
                key={`${seat}-competitor`}
              />
              Debater
            </label>
            <label className="flex items-center gap-1">
              <input
                type="radio"
                name="seat"
                value="judge"
                defaultChecked={seat === 'judge'}
                key={`${seat}-judge`}
              />
              Judge
            </label>
          </fieldset>
        </>
      ) : null}
      {emailOffered ? (
        <label className="flex flex-col gap-1 text-sm text-ink-muted">
          Their email
          <input
            id={emailField(room)}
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
          formNoValidate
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
            id={linkField(room)}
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
