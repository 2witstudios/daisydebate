import { processRoute } from '../../../../../server/process-app';
import { clubComposition } from '../../../../../features/clubs/composition';

type Params = Awaited<RouteContext<'/api/clubs/[club]/leave'>['params']>;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** A seat holder leaves the club: their seat and their membership (LAUNCH-19.12). */
export const POST = processRoute.withParams(
  clubComposition,
  (routes) =>
    (request, { club }: Params) =>
      routes.leave(request, club),
);
