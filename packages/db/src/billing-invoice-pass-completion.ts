import { eq } from 'drizzle-orm';
import { createAppError } from '@daisy/errors';
import {
  advanceCleanup,
  recordInvoiceEnumeration,
  headRetention,
  ownsCleanupClaim,
  type InvoicePass,
  type CleanupWork,
  type BillingPaymentObservation,
} from '@daisy/protocol/billing';
import { cleanupFacts, cleanupContext } from './billing-cleanup-authority';
import { currentPassMembers } from './billing-invoice-pass-authority';
import { billingPaymentObservations } from './schema/billing-payment-observations';
import { paymentObservationValues } from './billing-payment-observation-write';
import type { Tx } from './tx';
export async function finishInvoice(
  tx: Tx,
  input: {
    readonly state: Parameters<typeof advanceCleanup>[0];
    readonly work: CleanupWork;
    readonly claimId: string;
    readonly witness: BillingPaymentObservation;
    readonly current: InvoicePass | null;
    readonly coverage: unknown;
    /** Only who and which job: every fact and instant it decides from is read here. */
    readonly jobId: string;
    readonly owner: { readonly userId: string; readonly closedAt: string };
  },
) {
  const { current, jobId, owner } = input;
  if (
    current?.phase !== 'verify-invoice' ||
    input.state.kind === 'acknowledged' ||
    !input.state.claim
  )
    throw createAppError('CONFLICT');
  const members = await currentPassMembers(tx, current);
  const at = await cleanupContext(tx, jobId, undefined);
  const authority = {
    now: at.now,
    jobId,
    userId: owner.userId,
    claim: input.state.claim,
  };
  if (
    headRetention(current.owner, current.head.reads, members, authority) !==
      'retained' ||
    !ownsCleanupClaim(input.state, input.claimId, input.work, at)
  )
    throw createAppError('CONFLICT');
  const result = recordInvoiceEnumeration(input.witness, input.coverage, {
    ...owner,
    now: at.now,
  });
  if (result.kind !== 'recorded') throw createAppError('CONFLICT');
  await tx
    .update(billingPaymentObservations)
    .set(paymentObservationValues(result.observation))
    .where(eq(billingPaymentObservations.id, result.observation.id));
  // The next state is decided from the money facts this write left, which
  // are the facts the cleanup guard reads: read before it, the resolved
  // invoice still counted as owed, so the last invoice asked for a head
  // restart the guard refused on every claim (ISSUE-1584). Its instant is
  // read after them too, as every other cleanup writer does, so the job's
  // next due time is measured from its own write.
  const facts = await cleanupFacts(tx, owner.userId);
  const decided = await cleanupContext(tx, jobId, facts.effects);
  return advanceCleanup(
    input.state,
    {
      kind: 'retained',
      claimId: input.claimId,
      work: input.work,
      observation: result.observation,
    },
    { ...decided, observationOwner: owner },
  );
}
