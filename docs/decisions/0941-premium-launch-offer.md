# 0941: Premium's launch offer and the free trial

Status: accepted on the owner's behalf (point guard, 2026-11-29: DEC-514 and
DEC-515, open to the owner's confirmation or overrule; slice
premium-launch-offer, tasks LAUNCH-5.1 to LAUNCH-5.7). Amends
[ADR 0146](0146-premium-twenty-unlimited-fair-use.md) §1, §4, §5 and §6,
[ADR 0921](0921-bot-debates-release.md)'s consequence on the free AI judge,
and [ADR 0117](0117-premium-billing.md)'s recorded default that binds the
free judge to the free bot Round (DEC-362, DEC-367).

## Context

ADR 0146 set Premium at USD 20 a month, unlimited, with bot debates its most
expensive part. ADR 0921 took bot debates out of the offer, so USD 20 bought
what costs cents per use. It also left a free account able to try only Round
analysis, because its free AI judge was admitted only together with its free
bot Round. The point guard decided both on the owner's behalf (DEC-514,
answering ISSUE-1536; DEC-515, answering ISSUE-1535). Both stay open to the
owner, so each must be one value to change.

## Decision

1. **One catalog of Premium offers.** `premiumOffers` in
   `features/billing/premium-price.ts` names every price Premium is or was
   sold at. The launch offer is USD 1000 minor units, lookup key
   `daisy_premium_monthly_usd_10`. The full offer is USD 2000,
   `daisy_premium_monthly_usd_20`. `premiumOfferOnSale` is the one line that
   names the offer a new Checkout sells, and it is the launch offer. A new
   Checkout verifies exactly that offer by amount and lookup key, so a
   deployment still configured with the USD 20 price refuses to sell it.
2. **A subscriber keeps their price.** Subscription, invoice and closure
   reads accept every offer in the catalog. An invoice still settles a period
   only at its own subscription's amount. A subscription bought before offers
   had lookup keys carries none and is still read by amount.
3. **The price does not follow the `bot-debates` flag.** That flag has
   account overrides (ADR 0921), so a flag-driven price would quote accounts
   differently and would need a second configured Stripe price. The release
   that ships bot debates to everyone changes `premiumOfferOnSale` to the full
   offer and sets `STRIPE_PREMIUM_PRICE_ID` to its price.
4. **Copy says the launch price is kept.** While the launch offer is on sale,
   `premiumPriceNote` says "Launch price, yours for as long as you stay
   subscribed." /pricing, /premium and billing settings show it, and /pricing
   asks "Will my Premium price go up?". Neither says why the price is low or
   what it becomes, because that would name bot debates.
5. **The free trial is one value per kind.** `freeTrial` in
   `packages/auth/src/allowance-ceilings.ts` is one AI-judged casual Round,
   one Round analysis and one bot Round (spent only where bot debates are
   released). The free tier compares each kind's lifetime use with it. Unlike
   the Premium ceilings, the trial is public: `freeTrialText` and
   `casualAiJudgeCostText` word it for /pricing, /premium, help and the
   judging guide, so the pages follow an overrule.
6. **The free AI judge is not bound to a bot Round.** The binding (DEC-362,
   DEC-367) is removed outright: `freeBotRoundId`, the `free-judge-unbound`
   refusal, the Room's `with-bot` seating, the binding-release policy, and
   `usage_reservations.binds_free_judge` and `binding_released_at` with their
   CHECK and partial unique index, and the attribution trigger's binding terms
   (`guard_usage_attribution()` no longer compares the binding column or guards
   its release). A free host's first casual AI judge is free
   on any Round, with or without a bot. Abandoning an undispatched Round
   releases its reserved use as before, so that trial is the trial again.
7. **Each kind in a bundle takes its own source.** A bot Round with its AI
   judge admits whole or not at all, as before. The bot may come from a beta
   month while the judge comes from the free trial, when the host seats it.
   Train practice seats an AI judge by itself only when the account includes
   AI judging (the catalog's `botDebateAiJudge` never counts the trial), so a
   practice Round never spends the trial unasked.
8. **The offer appears the moment the trial is used up.** The delivered
   Round analysis that was its reader's free one (its `round_analysis`
   reservation on this Round is held from the free tier), read while the
   reader still has no analysis left, carries `premiumOffer: 'trial-used'`,
   and the page shows the Premium panel under the report. A paid report read
   after Premium lapses carries none. The host of a completed casual Round whose AI judge was their
   free trial, and who holds no AI judging now, reads the same offer beside
   the result from its own read (`/api/rounds/[roundId]/ai-judge-trial`),
   never from the ballot read, which stays identical with or without
   Premium. When the analysis card already shows a panel, this offer is a
   line (ADR 0933 §3). A Youth Round, a Premium holder, any viewer but the
   host, or a failed read gets none. The reach-for-a-second moments of
   ADR 0146 §8 and ADR 0933 stand: a spent free AI judge shows "You’ve used
   your free AI-judged Round" where the host would seat the next one.

## Consequences

- Staging and production need a USD 10 monthly price with lookup key
  `daisy_premium_monthly_usd_10` named by `STRIPE_PREMIUM_PRICE_ID`
  (LAUNCH-5.h, owner). Until then, Checkout refuses the configured price by
  design.
- An owner overrule is one line: the offer on sale, or a kind's trial.
- A free account's AI judging costs one judged Round, about USD 0.16
  together with its analysis (DEC-515's estimate).
- The usage ledger loses two columns. Pre-ship, the drop is stated, not
  staged (DEC-304).
