import { assertNever } from '@daisy/protocol/assert-never';
import type { AllowanceDecision } from '@daisy/protocol/billing';
import { instrumented, type DatabaseEventSink } from './instrumented';
import { sharedAccount, type Caller } from './room-command-facts';
import { inTransaction, type TxSource } from './tx';
import { readAllowanceLocked, type AiAllowanceOptions } from './usage-ledger';

/**
 * Where one kind of the free trial (ADR 0941 §5) stands for its own account:
 * `trial` while the trial still admits it, `included` when Premium (or a
 * beta grant) does, even at its daily fair-use ceiling, `used` once the
 * trial is spent and nothing else admits it, `unavailable` for any other
 * refusal.
 */
type TrialKindStanding = 'trial' | 'included' | 'used' | 'unavailable';

/** The two kinds a free account may try (bot Rounds are not offered, ADR 0921). */
export type TrialStanding = {
  readonly casualJudge: TrialKindStanding;
  readonly roundAnalysis: TrialKindStanding;
};

/** A preview decision's standing; the lifetime source is the free trial. */
function trialKindStanding(decision: AllowanceDecision): TrialKindStanding {
  if (decision.kind === 'admit')
    return decision.reservations.every(
      (reservation) => reservation.source.kind === 'lifetime',
    )
      ? 'trial'
      : 'included';
  switch (decision.reason) {
    case 'free-limit-reached':
      return 'used';
    // Only a Premium source reaches the fair-use ceiling: still Premium today.
    case 'abuse-ceiling':
      return 'included';
    case 'not-eligible':
    case 'invalid-facts':
    case 'renewal-grace':
      return 'unavailable';
    default:
      return assertNever(decision.reason);
  }
}

const unavailable: TrialStanding = {
  casualJudge: 'unavailable',
  roundAnalysis: 'unavailable',
};

/**
 * The caller's own free-trial standing, for display only: the same allowance
 * quote each admission rereads under its fence, previewed for a new Round.
 * No count, limit or period leaves it (PYL-10).
 */
export const trialStandingReads = ({
  database,
  allowance,
  eventSink,
}: {
  readonly database: TxSource;
  readonly allowance?: AiAllowanceOptions | undefined;
  readonly eventSink?: DatabaseEventSink | undefined;
}) => ({
  readOwnTrialStanding(caller: Caller): Promise<TrialStanding> {
    return instrumented(eventSink, 'readOwnTrialStanding', () =>
      inTransaction(database, async (tx) => {
        if (!allowance) return unavailable;
        const account = await sharedAccount(tx, caller);
        if (!allowance.accountEligible(account)) return unavailable;
        const quote = async (kind: 'casual_judge' | 'round_analysis') =>
          trialKindStanding(
            (
              await readAllowanceLocked(tx, {
                account,
                request: { kind, roundId: null },
                decide: allowance.decide,
              })
            ).decision,
          );
        return {
          casualJudge: await quote('casual_judge'),
          roundAnalysis: await quote('round_analysis'),
        };
      }),
    );
  },
});
