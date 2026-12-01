import { floorGovernanceOperations } from '../media-floor-governance';
import { resourcesOf } from '../resource-handles';
import type { DatabaseResources } from '../resources';
import { namedLaneOperations } from '../instrumented';

/**
 * Web's floor governance (LAUNCH-7.1), on the control lane: a competitive
 * burst must never starve the renewal and close every microphone.
 */
export const createFloorGovernanceStore = (resources: DatabaseResources) => {
  const { lane } = resourcesOf(resources);
  return namedLaneOperations({
    floorGovernance: namedLaneOperations(
      floorGovernanceOperations({ database: lane('control').database }),
    ),
  });
};
export type FloorGovernanceStore = ReturnType<
  typeof createFloorGovernanceStore
>;
