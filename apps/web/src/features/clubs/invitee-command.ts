import type { BillingStore } from '@daisy/db/stores/billing';
import { decideClubSeating } from '@daisy/protocol/club-seats';
import {
  decideSeatAdmission,
  seatAcceptRefusal,
} from '@daisy/protocol/club-admission';
import { subscriptionAccess } from '@daisy/auth/authorization';
import type { MemberCaller } from '../auth/member-boundary';

type Store = Pick<ReturnType<BillingStore['clubSeats']>, 'answerCommand'>;

/**
 * Invitation policy is evaluated on the addressed invitee's fresh fenced
 * seating. Accepting a seat of a paid club also admits a waiting invitee
 * through the gate (ADR 0974, LAUNCH-19.9); a waiting invitee the seat
 * cannot admit is refused and the invitation stays open (ADR 0977).
 */
export function runClubInviteeCommand(
  store: Store,
  subject: MemberCaller,
  organizationId: string,
  invitationId: string,
  answer: 'accept' | 'decline',
) {
  return store.answerCommand(
    subject,
    organizationId,
    invitationId,
    answer,
    async (session) => {
      const loaded = await session.load();
      const decision = decideClubSeating(
        loaded.before,
        answer === 'accept'
          ? {
              kind: 'accept',
              invitationId,
              userId: subject.userId,
              seatedElsewhere: loaded.elsewhere,
            }
          : { kind: 'decline', invitationId },
        loaded.now,
      );
      if (decision.kind === 'refused')
        return { kind: 'refused', reason: decision.reason };
      const admission =
        answer === 'accept'
          ? decideSeatAdmission({
              paid:
                loaded.evidence !== null &&
                subscriptionAccess(loaded.evidence, loaded.now).kind !== 'none',
              account: loaded.account,
              seatCount: loaded.before.seatCount,
              admittedBySeats: loaded.admittedBySeats,
            })
          : null;
      // A waiting account takes the seat only when it lets them in (ADR 0977).
      const blocked = admission ? seatAcceptRefusal(admission) : null;
      if (blocked) return { kind: 'refused', reason: blocked };
      await loaded.apply(decision.state, {
        admit: admission?.kind === 'admit',
      });
      return { kind: 'changed' };
    },
  );
}
