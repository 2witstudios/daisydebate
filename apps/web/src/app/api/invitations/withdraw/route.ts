import { processRoute } from '../../../../server/process-app';
import { memberInvitationComposition } from '../../../../features/member-invitations/composition';
export const runtime = 'nodejs';
export const POST = processRoute(
  memberInvitationComposition,
  (routes) => routes.withdraw,
);
