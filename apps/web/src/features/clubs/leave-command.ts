import type { BillingStore } from '@daisy/db/stores/billing';
import { decideClubLeave } from '@daisy/protocol/club-seats';
import type { MemberCaller } from '../auth/member-boundary';

type Store = Pick<ReturnType<BillingStore['clubSeats']>, 'leaveCommand'>;

/**
 * A seat holder leaves the club (LAUNCH-19.12): decided on the fresh fenced
 * seating, so the manager is refused and a holder without a seat is told so.
 */
export function runClubLeaveCommand(
  store: Store,
  subject: MemberCaller,
  organizationId: string,
) {
  return store.leaveCommand(subject, organizationId, async (session) => {
    const loaded = await session.load();
    const decision = decideClubLeave(
      loaded.before,
      { userId: subject.userId, managerUserId: loaded.managerUserId },
      loaded.now,
    );
    if (decision.kind === 'refused')
      return { kind: 'refused', reason: decision.reason };
    await loaded.apply(decision.state);
    return { kind: 'changed' };
  });
}
