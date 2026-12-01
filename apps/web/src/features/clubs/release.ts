import { awaitsApproval } from '@daisy/auth';
import { requestIdentity } from '../../lib/page-reads';
import { isReleaseEnabled } from '../flags/server';

/**
 * Whether clubs (ADR 0148) are released to this request's viewer, for the
 * pages that only lead to them, such as onboarding's host step (LAUNCH-19.6).
 */
export async function clubsReleased(): Promise<boolean> {
  const identity = await requestIdentity();
  return isReleaseEnabled(
    'club-seats',
    identity.state === 'member' || awaitsApproval(identity)
      ? identity.principal.userId
      : null,
  ).catch(() => false);
}
