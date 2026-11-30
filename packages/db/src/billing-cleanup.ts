import { instantMs } from '@daisy/clock';
import { and, eq, isNotNull } from 'drizzle-orm';
import { createAppError } from '@daisy/errors';
import {
  advanceCleanup,
  cleanupWork,
  cleanupWorkSchema,
  startCleanup,
  ownsCleanupClaim,
  type CleanupEvent,
  type CleanupWork,
} from '@daisy/protocol/billing';
import type { BoundedTransaction } from './bounded-transaction';
import {
  createBillingCleanupResources,
  currentCleanupResolution,
} from './billing-cleanup-resources';
import { createBillingPaymentObservations } from './billing-payment-observations';
import { createBillingPaymentRecording } from './billing-payment-recording';
import { createBillingPaymentProgress } from './billing-payment-progress';
import { createBillingObservationRevisit } from './billing-observation-revisit';
import { createBillingInvoiceDiscovery } from './billing-invoice-discovery';
import { createBillingInvoiceRecording } from './billing-invoice-recording';
import { createBillingInvoiceIdentity } from './billing-invoice-identity';
import { createBillingCleanupRechecks } from './billing-cleanup-rechecks';
import { createBillingCleanupOverdue } from './billing-cleanup-overdue';
import { privacyJobs } from './schema/privacy-jobs';
import { billingCustomers } from './schema/billing-customers';
import { readFrozenBillingOffer } from './billing-frozen-offer';
import {
  cleanupContext,
  cleanupFacts,
  lockCleanupJob,
} from './billing-cleanup-authority';
import type { Tx } from './tx';

/** Stripe alone consumes its typed execution state and queue outcome in this current-service transaction. */
export function createBillingCleanup(input: {
  readonly run: BoundedTransaction;
  readonly nextId: () => string;
}) {
  return {
    ...createBillingCleanupResources(input.run),
    ...createBillingPaymentObservations(input),
    ...createBillingPaymentRecording(input),
    ...createBillingPaymentProgress(input),
    ...createBillingObservationRevisit(input),
    ...createBillingInvoiceDiscovery(input),
    ...createBillingInvoiceRecording(input),
    ...createBillingInvoiceIdentity(input),
    ...createBillingCleanupRechecks(input),
    ...createBillingCleanupOverdue(input),
    frozenOffer(
      jobId: string,
      claimId: string,
      work: CleanupWork,
      vendorSubscriptionId: string,
    ) {
      return input.run(async (tx) => {
        const locked = await lockCleanupJob(tx, jobId);
        if (
          !locked?.state ||
          !/^sub_[A-Za-z0-9_]{1,251}$/.test(vendorSubscriptionId)
        )
          return { kind: 'unresolved' } as const;
        const facts = await cleanupFacts(tx, locked.userId);
        if (facts.route.kind !== 'owned')
          return { kind: 'unresolved' } as const;
        const source = await readFrozenBillingOffer(tx, {
          owner: { kind: 'account', userId: locked.userId },
          mode: facts.route.mode,
          customerId: facts.route.customerId,
          vendorSubscriptionId,
        });
        const context = await cleanupContext(tx, jobId, facts.effects);
        if (
          !ownsCleanupClaim(locked.state, claimId, work, context) ||
          !source ||
          instantMs(source.admittedAt) > instantMs(locked.closedAt)
        )
          return { kind: 'unresolved' } as const;
        return {
          kind: 'owned' as const,
          source,
          owner: {
            mode: facts.route.mode,
            customerId: facts.route.customerId,
            priceId: source.priceId,
            vendorSubscriptionId,
          },
        };
      });
    },
    inspect(jobId: string, claimId: string, work: CleanupWork) {
      const parsed = cleanupWorkSchema.safeParse(work);
      if (!parsed.success) return Promise.resolve({ kind: 'refuse' } as const);
      return input.run(async (tx) => {
        const locked = await lockCleanupJob(tx, jobId);
        if (!locked?.state) return { kind: 'refuse' } as const;
        const facts = await cleanupFacts(tx, locked.userId);
        const context = await cleanupContext(tx, jobId, facts.effects);
        if (!ownsCleanupClaim(locked.state, claimId, parsed.data, context))
          return { kind: 'refuse' } as const;
        return {
          kind: 'current' as const,
          userId: locked.userId,
          closedAt: locked.closedAt,
          now: context.now,
          attempts: locked.row.attempts,
          facts,
        };
      });
    },
    claim(jobId: string) {
      return input.run(async (tx) => {
        const locked = await lockCleanupJob(tx, jobId);
        if (!locked) return { kind: 'idle' } as const;
        const facts = await cleanupFacts(tx, locked.userId);
        const context = await cleanupContext(tx, jobId, facts.effects);
        if (instantMs(context.now) < locked.row.retryAt.getTime())
          return { kind: 'idle' } as const;
        const state =
          locked.state ?? startCleanup(jobId, locked.row.retryAt.toISOString());
        if (!state) throw createAppError('INVARIANT');
        const transition = advanceCleanup(
          state,
          { kind: 'claim', claimId: input.nextId() },
          context,
        );
        if (transition.kind !== 'claimed') return { kind: 'idle' } as const;
        const work = cleanupWork(transition.state);
        if (!work)
          throw createAppError('INVARIANT', 'Claim has no cleanup work');
        await tx
          .update(privacyJobs)
          .set({ billingCleanup: transition.state })
          .where(eq(privacyJobs.id, jobId));
        return {
          kind: 'claimed' as const,
          state: transition.state,
          work,
          userId: locked.userId,
          closedAt: locked.closedAt,
          attempts: locked.row.attempts,
          facts,
        };
      });
    },
    record(
      jobId: string,
      event: Exclude<CleanupEvent, { kind: 'claim' | 'retained' }>,
    ) {
      if (needsObservationWrite(event)) return Promise.resolve('idle' as const);
      return input.run(async (tx) => {
        const locked = await lockCleanupJob(tx, jobId);
        if (!locked?.state) return 'idle' as const;
        if (
          event.kind === 'resolved' &&
          !(await currentCleanupResolution(tx, locked.userId, event))
        )
          return 'idle' as const;
        const facts = await cleanupFacts(tx, locked.userId);
        const context = await cleanupContext(tx, jobId, facts.effects);
        const transition = advanceCleanup(locked.state, event, context);
        if (transition.kind === 'idle' || transition.kind === 'claimed')
          return 'idle' as const;
        const state = transition.state;
        if (state.kind === 'acknowledged') {
          await tx
            .update(privacyJobs)
            .set({
              billingCleanup: state,
              status: 'succeeded',
              succeededAt: new Date(state.checkedAt),
            })
            .where(eq(privacyJobs.id, jobId));
          await removeConfirmedCustomerMapping(
            tx,
            locked.userId,
            state.outcome,
            facts.effects.mappedCustomers,
          );
          return 'complete' as const;
        }
        await tx
          .update(privacyJobs)
          .set({
            billingCleanup: state,
            retryAt: new Date(state.retryAt),
            attempts:
              locked.row.attempts + (transition.kind === 'failure' ? 1 : 0),
          })
          .where(eq(privacyJobs.id, jobId));
        return transition.kind;
      });
    },
  };
}

function needsObservationWrite(event: CleanupEvent) {
  return (
    event.kind === 'retained' ||
    event.kind === 'invoice-identity-retained' ||
    (event.kind === 'page' &&
      event.work.kind === 'scan' &&
      event.work.lane === 'invoices')
  );
}

async function removeConfirmedCustomerMapping(
  tx: Tx,
  userId: string,
  outcome: 'vendor-deleted' | 'no-vendor-effects',
  mappedCustomers: number,
) {
  if (outcome !== 'vendor-deleted') return;
  // The account/job fence makes confirmation and removal atomic;
  // retained financial obligations keep their own original routing.
  const removed = await tx
    .delete(billingCustomers)
    .where(
      and(
        eq(billingCustomers.userId, userId),
        isNotNull(billingCustomers.closedAt),
      ),
    )
    .returning({ id: billingCustomers.id });
  if (removed.length !== mappedCustomers) throw createAppError('CONFLICT');
}
