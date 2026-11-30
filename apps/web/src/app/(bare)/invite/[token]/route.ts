import { processRoute } from '../../../../server/process-app';
import { memberInvitationComposition } from '../../../../features/member-invitations/composition';

type Params = Awaited<RouteContext<'/invite/[token]'>['params']>;

export const runtime = 'nodejs';

/** /invite/:token: a member's shared link; it moves the token into a cookie. */
export const GET = processRoute.withParams(
  memberInvitationComposition,
  (routes) =>
    (request, { token }: Params) =>
      routes.hold(request, token),
);
