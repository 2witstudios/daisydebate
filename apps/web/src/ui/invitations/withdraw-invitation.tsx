'use client';

import { ActionForm, type FormStateAction } from '../form-action/action-form';
import { Announcement } from '../components/announcement/announcement';
import { Button } from '../components/button/button';

/** Withdraw one waiting invitation; the list it sits in is read again after. */
export function WithdrawInvitation({
  invitationId,
  action,
}: {
  readonly invitationId: string;
  readonly action: FormStateAction;
}) {
  return (
    <ActionForm action={action} label="Withdraw invitation">
      {({ error, pending }) => (
        <>
          <input type="hidden" name="invitationId" value={invitationId} />
          <Button variant="ghost" type="submit" disabled={pending}>
            Withdraw
          </Button>
          {error === undefined ? null : (
            <Announcement
              as="span"
              kind="problem"
              className="text-sm text-ink-muted"
            >
              {error}
            </Announcement>
          )}
        </>
      )}
    </ActionForm>
  );
}
