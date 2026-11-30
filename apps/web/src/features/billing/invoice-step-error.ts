/**
 * How Stripe answered a closure cleanup's finalize or void (ISSUE-1588), as
 * a fixed class a log line may carry, never Stripe's message: it declined the
 * step (an invalid request: a payment applied or in flight, no longer a draft
 * or open), it denied the key, or it could not be reached.
 */
type InvoiceStepError =
  'stripe-refused' | 'stripe-denied' | 'stripe-unavailable';

export function invoiceStepError(error: unknown): InvoiceStepError {
  const status =
    typeof error === 'object' && error !== null
      ? (error as { readonly statusCode?: unknown }).statusCode
      : undefined;
  if (status === 400) return 'stripe-refused';
  return status === 401 || status === 403
    ? 'stripe-denied'
    : 'stripe-unavailable';
}
