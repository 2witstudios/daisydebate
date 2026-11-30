import type { App } from '../../server/app';
import { memberHttpBoundary } from '../auth/member-boundary';
import { ROUND_POLICY } from './round-policy';

/**
 * One session, origin and budget composition for every Round route. The
 * budget survives a Redis outage (LAUNCH-8.8b): a live Round's members keep
 * reading and acting in it.
 */
export const composeRoundMemberDependencies = (app: App) => ({
  ...memberHttpBoundary(app),
  limiter: () => app.roundLimiter,
  ...ROUND_POLICY,
});
