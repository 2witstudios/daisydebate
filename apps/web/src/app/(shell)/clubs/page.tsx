import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireAccess } from '../../../features/access/page-access';
import type { SearchParams } from '../../../features/access/decision';
import { clubsIndexViewSchema } from '../../../features/clubs/views';
import { ClubsIndexPage } from '../../../ui/clubs/clubs-index-page';
import { readOwnRoute } from '../../../server/render-read';
import { GET } from '../../api/clubs/route';
import { requireClubRelease } from './release';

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
  return <ClubsIndexPage view={view} />;
}
