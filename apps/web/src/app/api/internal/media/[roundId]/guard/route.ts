import { processRoute } from '../../../../../../server/process-app';
import { floorGuardComposition } from '../../../../../../features/round-media/composition';

export const runtime = 'nodejs';
export const POST = processRoute(
  floorGuardComposition,
  (routes) => routes.handle,
);
