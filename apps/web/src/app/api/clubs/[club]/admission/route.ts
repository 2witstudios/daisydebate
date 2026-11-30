import { processRoute } from '../../../../../server/process-app';
import { clubComposition } from '../../../../../features/clubs/composition';

type Params = Awaited<RouteContext<'/api/clubs/[club]/admission'>['params']>;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** A paid club's waiting manager lets themselves in (ADR 0974). */
export const POST = processRoute.withParams(
  clubComposition,
  (routes) =>
    (request, { club }: Params) =>
      routes.admission(request, club),
);
