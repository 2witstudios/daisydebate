import { z } from 'zod';

const minor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const invoice = z.object({
  object: z.literal('invoice'),
  status: z.enum(['draft', 'open', 'paid', 'uncollectible', 'void']),
  amount_paid: minor,
});

type UncollectedInvoiceStep = 'finalize' | 'void' | null;

/**
 * What closure cleanup does with an owned invoice of a closed account that
 * moved no money (ISSUE-1588). Cancelling the subscription stops Stripe from
 * collecting its open and draft invoices without ending them, so cleanup
 * ends them itself: a draft is finalized without collection, then voided, and
 * voiding cancels its default payment, which then reads as no money moved.
 * An invoice with any amount paid is never touched: its money follows the
 * refund path. Anything unreadable is left alone. An `uncollectible`
 * invoice is still payable, so it is voided too.
 */
export function uncollectedInvoiceStep(raw: unknown): UncollectedInvoiceStep {
  const parsed = invoice.safeParse(raw);
  if (!parsed.success || parsed.data.amount_paid !== 0) return null;
  if (parsed.data.status === 'draft') return 'finalize';
  return parsed.data.status === 'open' || parsed.data.status === 'uncollectible'
    ? 'void'
    : null;
}
