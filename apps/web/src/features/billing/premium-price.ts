import { z } from 'zod';

/** A price Daisy sells Premium at: its monthly amount and Stripe lookup key. */
export type PremiumOffer = {
  readonly unitAmount: number;
  readonly lookupKey: string;
};

/**
 * Every Premium offer Daisy sells or has sold (DEC-514). The launch offer is
 * USD 10 a month while bot debates are held back; the full offer, USD 20,
 * is what new subscribers pay once they ship. A subscriber keeps the offer
 * they bought for as long as the subscription runs, so every offer here
 * stays verifiable after it leaves sale.
 */
export const premiumOffers = {
  launch: { unitAmount: 1000, lookupKey: 'daisy_premium_monthly_usd_10' },
  full: { unitAmount: 2000, lookupKey: 'daisy_premium_monthly_usd_20' },
} as const satisfies Record<string, PremiumOffer>;

/**
 * The one offer a new Checkout sells (DEC-514). This line is the price: the
 * release that ships bot debates changes it to `premiumOffers.full`, and an
 * owner overrule changes it here. Nothing else spells an amount.
 */
export const premiumOfferOnSale: PremiumOffer = premiumOffers.launch;

/** "$10/month" from minor units: a subscriber's own price, or the offer's. */
export const monthlyPrice = (minor: number) => {
  const dollars = minor / 100;
  return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}/month`;
};
/** The offer on sale as copy shows it. */
export const premiumOfferPrice = monthlyPrice(premiumOfferOnSale.unitAmount);

/**
 * The promise beside the price while the launch offer is on sale (DEC-514):
 * a subscriber keeps it. It never says why the price is low or what it
 * becomes, which would name bot debates (ADR 0921). Null at any other offer.
 */
export const premiumPriceNote: string | null =
  premiumOfferOnSale === premiumOffers.launch
    ? 'Launch price, yours for as long as you stay subscribed.'
    : null;

/** A licensed USD price billed every month: Premium's and Club's share it. */
export const monthlyPriceShape = {
  id: z
    .string()
    .regex(/^price_[A-Za-z0-9_]+$/)
    .max(255),
  currency: z.literal('usd'),
  livemode: z.boolean(),
  recurring: z.object({
    interval: z.literal('month'),
    interval_count: z.literal(1),
    usage_type: z.literal('licensed'),
  }),
};

/** A new Checkout verifies exactly the offer on sale, by amount and lookup key. */
export const premiumPriceSchema = z.object({
  ...monthlyPriceShape,
  unit_amount: z.literal(premiumOfferOnSale.unitAmount),
  lookup_key: z.literal(premiumOfferOnSale.lookupKey),
});

/** The amounts a subscriber may hold: every offer, on sale or not. */
export const subscribedAmounts: readonly number[] = Object.values(
  premiumOffers,
).map((offer) => offer.unitAmount);

/**
 * Subscription, invoice and closure reads verify the price the subscriber
 * holds: any offer in the catalog. A subscription bought before offers had
 * lookup keys carries none. Each invoice line must still equal its own
 * subscription's amount.
 */
export const subscribedPriceSchema = z.object({
  ...monthlyPriceShape,
  lookup_key: z.string().max(200).nullable().optional(),
  unit_amount: z
    .number()
    .int()
    .refine((amount) => subscribedAmounts.includes(amount)),
});
