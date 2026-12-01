import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireAccess } from '../../../features/access/page-access';
import type { SearchParams } from '../../../features/access/decision';
import { clubsIndexViewSchema } from '../../../features/clubs/views';
import { ClubsIndexPage } from '../../../ui/clubs/clubs-index-page';
import { readOwnRoute } from '../../../server/render-read';
import { GET } from '../../api/clubs/route';
import { requireClubRelease } from './release';
import { clubLeaveAction } from './actions';

export const metadata: Metadata = { title: 'Your clubs' };

/** The clubs a person manages and the seat they hold (LAUNCH-19.6). */
export default async function Clubs({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const identity = await requireAccess('/clubs', searchParams);
  await requireClubRelease(identity);
  const view = await readOwnRoute(GET, '/api/clubs', clubsIndexViewSchema);
  if (!view) notFound();
  // A seat holder who manages that same club frees it on Seats instead.
  const leaving =
    view.seat !== null && !view.clubs.some((club) => club.id === view.seat?.id)
      ? clubLeaveAction.bind(null, view.seat.id)
      : null;
  return <ClubsIndexPage view={view} leaveAction={leaving} />;
}
