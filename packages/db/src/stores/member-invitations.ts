import { memberInvitationOperations } from '../member-invitations';
import { resourcesOf } from '../resource-handles';
import type { DatabaseResources } from '../resources';
import { namedLaneOperations } from '../instrumented';

/** Member invitations (LAUNCH-13), on the control lane with beta access. */
export const createMemberInvitationStore = (resources: DatabaseResources) => {
  const { lane, eventSink } = resourcesOf(resources);
  return namedLaneOperations(
    memberInvitationOperations({
      database: lane('control').database,
      eventSink,
    }),
  );
};
export type MemberInvitationStore = ReturnType<
  typeof createMemberInvitationStore
>;
