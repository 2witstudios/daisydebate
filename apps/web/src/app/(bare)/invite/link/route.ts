import { processRoute } from '../../../../server/process-app';
import { memberInvitationComposition } from '../../../../features/member-invitations/composition';

export const runtime = 'nodejs';

/**
 * /invite/link?token=…: a member's shared link. It moves the token into a
 * cookie; the token rides in the query, which telemetry scrubs, never in a
 * path.
 */
export const GET = processRoute(
  memberInvitationComposition,
  (routes) => routes.hold,
);
