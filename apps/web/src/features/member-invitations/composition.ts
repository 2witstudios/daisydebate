import { defineComposition } from '../../server/composition';
import type { App } from '../../server/app';
import { memberHttpBoundary } from '../auth/member-boundary';
import { inviteToRoom } from '../room-invitations/operations';
import { createMemberInvitationHandlers } from './handlers';
import {
  acceptMemberInvitation,
  createMemberInvitation,
  withdrawMemberInvitation,
} from './operations';

/** The member invitation routes over the app's store (LAUNCH-13). */
function composeMemberInvitationRoutes(app: App) {
  const nextId = () => app.ids.next();
  const deps = { store: app.database, nextId, clock: app.clock };
  return createMemberInvitationHandlers({
    boundary: memberHttpBoundary(app),
    create: (caller, command) => createMemberInvitation(deps, caller, command),
    withdraw: (caller, invitationId) =>
      withdrawMemberInvitation(deps, caller, invitationId),
    accept: (caller, input) =>
      acceptMemberInvitation(
        {
          ...deps,
          // The arrival's seat is ADR 0124's own Room invitation, as the inviter.
          issueRoomInvitation: (inviter, invitation) =>
            inviteToRoom({ store: app.database, nextId }, inviter, invitation),
          handoffFailed: (error) =>
            app.reporter.capture(error, {
              requestId: nextId(),
              route: 'invitations.accept',
              errorCode: 'INTERNAL',
            }),
        },
        caller,
        input,
      ),
  });
}

/** member-invitations: its route files bind here (`processRoute`). */
export const memberInvitationComposition = defineComposition(
  'member-invitations',
  (app) => composeMemberInvitationRoutes(app),
);
