import { businessOverviewOperations } from '../business-overview';
import { resourcesOf } from '../resource-handles';
import type { DatabaseResources } from '../resources';
import { namedLaneOperations } from '../instrumented';

/** The owner's aggregate business overview (docs/operations/business-overview.md), on the control lane. */
export const createBusinessOverviewStore = (resources: DatabaseResources) => {
  const { lane, eventSink } = resourcesOf(resources);
  return namedLaneOperations({
    ...businessOverviewOperations({
      database: lane('control').database,
      eventSink,
    }),
  });
};
export type BusinessOverviewStore = ReturnType<
  typeof createBusinessOverviewStore
>;
