import { processRoute } from '../../../../server/process-app';
import { assistantComposition } from '../../../../features/assistant/composition';

export const runtime = 'nodejs';

export const GET = processRoute(
  assistantComposition,
  (routes) => routes.conversation,
);
