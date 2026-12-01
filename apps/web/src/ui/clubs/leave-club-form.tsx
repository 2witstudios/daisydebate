'use client';

import type { FormAction } from '../form-action/form-action';
import { Button } from '../components/button/button';
import { ClubForm } from './club-form';
import type { ClubFormState } from './club-form-state';

/**
 * Leave a club (LAUNCH-19.12), with its consequence said before the step is
 * taken: the seat's Premium ends at the end of today (UTC) and the membership
 * ends now.
 */
export function LeaveClubForm({
  club,
  action,
}: {
  readonly club: string;
  readonly action: FormAction<ClubFormState>;
}) {
  return (
    <ClubForm action={action} label={`Leave ${club}`}>
      {({ pending }) => (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-ink-muted">
            You leave {club} now. Your seat’s Premium ends at the end of today
            (UTC).
          </p>
          <Button type="submit" variant="secondary" disabled={pending}>
            Leave {club}
          </Button>
        </div>
      )}
    </ClubForm>
  );
}
