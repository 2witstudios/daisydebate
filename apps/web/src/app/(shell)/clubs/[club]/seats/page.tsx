import type { Metadata } from 'next';
import { awaitsApproval } from '@daisy/auth';
import { notFound } from 'next/navigation';
import { requireAccess } from '../../../../../features/access/page-access';
import type { SearchParams } from '../../../../../features/access/decision';
import { clubSeatsViewSchema } from '../../../../../features/clubs/views';
import {
  ClubSeatsPage,
  seatFilters,
  type SeatFilter,
} from '../../../../../ui/clubs/seats-page';
import { readOwnRoute } from '../../../../../server/render-read';
import { GET } from '../../../../api/clubs/[club]/seats/route';
import { requireClubRelease } from '../../release';
import { clubSeatAction } from '../../actions';

import { readClubReleaseTabs } from '../releases/read';
import { requestOfficialStandingLobbies } from '../../../../../features/lobby/page-reads';
import { defaultStandingLobby } from '@daisy/protocol/lobby/eligibility';

export const metadata: Metadata = { title: 'Club seats' };

const clubId = /^[a-z0-9]{24}$/;

/** A club's seats, for its manager; anyone else finds no such page. */
export default async function ClubSeats({
  params,
  searchParams,
}: {
  params: Promise<{ club: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { club } = await params;
  const identity = await requireAccess(`/clubs/${club}/seats`, searchParams);
  await requireClubRelease(identity);
  if (!clubId.test(club)) notFound();
  const view = await readOwnRoute(
    (request) => GET(request, { params: Promise.resolve({ club }) }),
    `/api/clubs/${club}/seats`,
    clubSeatsViewSchema,
  );
  if (!view) notFound();
  const show = (await searchParams).show;
  const filter: SeatFilter = seatFilters.includes(show as SeatFilter)
    ? (show as SeatFilter)
    : 'everyone';
  // The official lobby that fits each ladder: Youth for under-18 holders
  // (club staff may host it), Open for adults (ADR 0162, LAUNCH-19.10).
  const lobbies = await requestOfficialStandingLobbies().catch(() => []);
  // Ladders that resolve to the same lobby (one admitting anyone) are one Room.
  const rounds: {
    ladders: ('youth' | 'open')[];
    lobby: { id: string; name: string };
  }[] = [];
  for (const ladder of ['youth', 'open'] as const) {
    const lobby = defaultStandingLobby(
      lobbies,
      ladder === 'youth' ? '16-17' : 'adult',
    );
    if (!lobby) continue;
    const same = rounds.find((round) => round.lobby.id === lobby.id);
    if (same) same.ladders.push(ladder);
    else
      rounds.push({
        ladders: [ladder],
        lobby: { id: lobby.id, name: lobby.name },
      });
  }
  return (
    <ClubSeatsPage
      rounds={rounds}
      releases={await readClubReleaseTabs(club)}
      view={view}
      filter={filter}
      action={clubSeatAction.bind(null, club)}
      waiting={awaitsApproval(identity)}
    />
  );
}
