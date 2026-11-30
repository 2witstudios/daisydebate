/** Which Stripe account a billing fact belongs to. */
export const billingModes = ['test', 'live'] as const;
export type BillingMode = (typeof billingModes)[number];
