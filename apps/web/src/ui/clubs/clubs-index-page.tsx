import Link from 'next/link';
import type { ClubsIndexView } from '../../features/clubs/views';
import { buttonClass } from '../components/button/button-class';
import { PageHeader } from '../components/page-header/page-header';
import { clubKindLabel, clubNotSoldText } from './club-copy';
import type { FormAction } from '../form-action/form-action';
import type { ClubFormState } from './club-form-state';
import { LeaveClubForm } from './leave-club-form';

/**
 * Your clubs (LAUNCH-19.6): the clubs you manage, each leading to its seats,
 * and the club whose seat gives you Premium. Starting a club is offered only
 * where it can be paid for.
 */
export function ClubsIndexPage({
  view,
  leaveAction = null,
}: {
  readonly view: ClubsIndexView;
  /** Leaving the club whose seat this is (LAUNCH-19.12); null where it is not offered. */
  readonly leaveAction?: FormAction<ClubFormState> | null;
}) {
  const start = view.startable ? (
    <Link href="/clubs/new" className={buttonClass('primary')}>
      Start a club
    </Link>
  ) : null;
  return (
    <div className="mx-auto flex w-full max-w-dash-column flex-col gap-6 px-6 pt-5 pb-8 max-compact:gap-4 max-compact:px-4">
      <PageHeader
        title="Your clubs"
        actions={view.clubs.length > 0 ? start : null}
      />
      {view.clubs.length > 0 ? (
        <ul aria-label="Clubs you manage" className="flex flex-col">
          {view.clubs.map((club) => (
            <li
              key={club.id}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4"
            >
              <div className="flex min-w-0 flex-col">
                <strong className="font-display text-lg">{club.name}</strong>
                <span className="text-sm text-ink-muted">
                  {clubKindLabel(club.kind)}
                </span>
              </div>
              <div className="flex flex-wrap gap-3">
                <Link
                  href={`/clubs/${club.id}/seats`}
                  className={buttonClass('primary')}
                >
                  Seats
                </Link>
                <Link
                  href={`/clubs/${club.id}/billing`}
                  className={buttonClass('secondary')}
                >
                  Billing
                </Link>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <section className="flex flex-col items-start gap-3 rounded-xl bg-surface p-6 shadow-1">
          <h2 className="font-display text-xl font-bold">No clubs yet</h2>
          {start ?? <p className="text-ink-muted">{clubNotSoldText}</p>}
        </section>
      )}
      {view.seat ? (
        <section className="flex flex-col gap-3">
          <p className="text-ink-muted">
            Your Premium is a seat from {view.seat.club}, managed by{' '}
            {view.seat.manager}.{' '}
            <Link href="/settings/billing" className="font-strong underline">
              See your billing
            </Link>
          </p>
          {leaveAction ? (
            <LeaveClubForm club={view.seat.club} action={leaveAction} />
          ) : view.clubs.some((club) => club.id === view.seat?.id) ? (
            <Link
              href={`/clubs/${view.seat.id}/seats`}
              className="self-start font-strong underline"
            >
              Free your seat on Seats
            </Link>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
