import type { Metadata } from 'next';
import { requireAccess } from '../../../../features/access/page-access';
import type { SearchParams } from '../../../../features/access/decision';
import { PageHeader } from '../../../../ui/components/page-header/page-header';
import { StartClubForm } from '../../../../ui/clubs/start-club-form';
import { clubsIndexViewSchema } from '../../../../features/clubs/views';
import { clubNotSoldText } from '../../../../ui/clubs/club-copy';
import { readOwnRoute } from '../../../../server/render-read';
import { GET } from '../../../api/clubs/route';
import { requireClubRelease } from '../release';
import { startClubAction } from '../actions';

export const metadata: Metadata = { title: 'Start a club' };

/**
 * Start a club: name, kind and seats, then Stripe Checkout. Where Club seats
 * cannot be sold, it says so before anything is created (LAUNCH-19.3).
 */
export default async function StartClub({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const identity = await requireAccess('/clubs/new', searchParams);
  await requireClubRelease(identity);
  // A failed read still shows the form: the create route refuses `not-sold`
  // itself, so a transient refusal never reads as a missing page.
  const view = await readOwnRoute(GET, '/api/clubs', clubsIndexViewSchema);
  const startable = view?.startable ?? true;
  return (
    <div className="mx-auto flex w-full max-w-dash-column flex-col gap-6 px-6 pt-5 pb-8 max-compact:gap-4 max-compact:px-4">
      <PageHeader
        title="Start a club"
        lede="Premium for every student you seat, on one bill. Seats move between students whenever you need."
      />
      {startable ? (
        <StartClubForm action={startClubAction} />
      ) : (
        <p className="rounded-xl bg-surface-sunken p-4">{clubNotSoldText}</p>
      )}
    </div>
  );
}
