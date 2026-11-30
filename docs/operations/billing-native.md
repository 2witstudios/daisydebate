# Native Billing journeys

The Billing plan and ADR 0117 own the policy and activation decisions. The
native routes compose the existing purchase and allowance authorities; they
never grant access from a browser return parameter.

`composeNativeBilling(app, stripe)` accepts the integration root's Stripe
instance. The Billing route binder receives the process App and vendor fetch
resource explicitly. Its resolver honors an injected adopted-App runtime or
lazily composes the pinned SDK resource for that App. Only resource composition
is cached; member authority and release decisions are read for each operation.
Configured but unavailable transport refuses; no-Stripe beta remains inert.

Display uses `isReleaseEnabled` with the same explicitly injected core request
reader. Billing management and admitted-attempt recovery remain reachable when
new purchases are dark; only fresh intent admission obtains mutation authority
from `requireFlagAdmission` inside its canonical account-fenced transaction.

- `POST /api/billing/checkout` accepts an empty native URL-encoded form only.
  Same-origin, authenticated identity and member budget precede durable
  admission. Price, quantity, customer, return origin and purchase identity are
  server-owned. Existing pending work recovers the same purchase. Unknown
  vendor results retain possible execution; they do not create a new customer
  or subscription. A validated open URL is exposed only after recording and
  re-reading the current owned session.
- `POST /api/billing/portal` uses the current account-fenced retained customer,
  configured mode and Portal configuration. A second ownership read after
  bounded vendor I/O prevents disclosing a session after closure wins. Portal
  operations do not read the new-purchase release flag.
- `GET /api/billing/settings` returns only the current member's projection.
  It carries no usage counters (PYL-10): the plan, its price and its dates.
  Bot debates are no part of the page or the offer (ADR 0921).
- `/settings/billing` renders ordinary POST forms without client JavaScript.
  Return query values are fixed notices only. Back from Checkout before the
  purchase settles, the page re-reads itself every three seconds until current
  evidence shows Premium, and after 90 seconds says plainly that confirmation
  is late; the return URL never confirms anything. The plan is one state
  (`billingSettingsSchema`): free, granted, club seat, Premium renewing on a
  date, renewing now (the hour Stripe holds a renewal as a draft,
  `renewal_due`, or the moments before that renewal is observed),
  cancelled until its end, payment due after a failed renewal (with the date
  DEC-364's grace ends), or ended (dated at the earlier of Stripe ending the
  subscription, its `ended_at`, and its paid period or grace running out;
  `owed` while Stripe still holds its unpaid invoice, when paying it in the
  Portal is the way back). A due renewal holds only while the newest
  observation still names it.
  `renewalSettlement` is the one rule, for Premium and Club plans alike, that
  reads a renewal as due or failed. The display Flag reader is new
  for each settings call; the durable purchase transaction independently
  obtains current Flags authority. Killing purchases does not disable Portal,
  reconciliation or erasure.

With Stripe billing configured, every document's CSP permits form redirects
to `https://checkout.stripe.com` and `https://billing.stripe.com`, and to
nowhere else off this origin. Without it the CSP names neither. Chromium
applies `form-action` to a native POST's redirect as well as its initial
same-origin destination, and it applies the policy of the document the
browser holds: after a link inside the app, that is whichever document loaded
first, not the page on screen. Member Billing (`/settings/billing`), Club
billing (`/clubs/<id>/billing`) and the host event upgrade
(`/host/tournaments/<slug>/upgrade`) each post such a form, so the directive
cannot be scoped to a path. The native handlers still validate ownership,
origin and the fixed vendor URL.

The configured hosted Checkout Session collects payment in Stripe. Portal
configuration and actual period-end cancellation must be qualified in test
mode before activation. Current paid/grace access is read from verified
subscription evidence using the existing policy, never from a successful
return URL or an active vendor label alone.

## Evidence boundaries

The server-only Billing route edge uses `createBillingNativeResolver` to lazily
compose its native operations with the pinned Stripe23.1/API2026-10-28.endive resource. Requests
have a five-second timeout and no automatic SDK retries; durable purchase
identity owns retries. Without Stripe configuration the resource is absent
and Checkout/Portal refuse while existing local allowance remains available.
The shared App/proxy imports only the operation contract and never the release
reader or its runtime composition. An adopted test app can use the same resolver
with its explicit transport or provide the existing native-runtime injection.
This route binding does not
establish background reconciliation, vendor cleanup or genuine hosted payment
qualification; those have separate runtime and proof obligations.

The native companion's port, boundary and server-render tests prove source
behavior only. The isolated PostgreSQL member fixture proves canonical account
fences, lifetime usage, completed-Session routing without paid grants and an
explicit `daisy_web` execution. Those fixtures use controlled observations,
not a claim of genuine Stripe payment or a browser journey.

Retain genuine test-mode Checkout/Portal lifecycle and actual production-server
browser proof separately with source hashes, commands, complete counts and
artifacts. Required scenarios include JS-off purchase, double submission and
lost response, foreign fields/origin, stale return claims, current release
kill, cancellation/management while purchases are dark, and correct usage.
Missing vendor configuration or resource admission is a named proof gap, never
a skipped or fake successful vendor flow. BILL-H/live identity, secrets,
production activation and the recorded minors/legal decisions remain human.

## Existing attempt repair

A current-service process sweep independently scans at most three existing
purchase identities per pass of its worker loop: every five seconds while it
finds work, backing off to a minute when idle (ADR 0154). A recorded Stripe
receipt or a purchase that maps its customer notifies `billing` work, which
wakes the purchase, subscription, refund and cleanup loops at once, so a
member back from Checkout waits seconds for Premium. Its worker has no
creation operation. It reads only the admitted mode, original offer and Session
identity; a replacement configured price cannot reprice an old attempt. Failed
identities remain durable while the indexed scan advances and revisits its head.
A read failure or absent response remains unknown, never an invented expiration.

Expiration first retrieves the same owned Session. The endive API errors when a
Session is already expired or no longer expirable, so retrying an expiration
whose successful reply was lost must recover its positive terminal state by GET.
An open result may proceed to one bounded expire request; a terminal completed or
expired result is recorded without another POST. Identity/source validation
still precedes all later effects. The two requests are bounded independently.
See [Stripe's pinned expiration contract](https://docs.stripe.com/api/checkout/sessions/expire).

Verified late Session facts use the existing current-service/account-fenced
recovery transaction, preserving the original purchase/key and atomically
reopening closed-account cleanup when facts change. Drain waits for an in-flight
positive effect to be accounted for. This source and controlled fault tests do
not establish genuine paid lifecycle or browser acceptance.

An explicitly composed process may adopt its App together with its vendor
transport through `adoptProcessApp(app, vendorFetch)`. Routes and the real
subscription, purchase and refund workers share that frozen transport. Adoption
refuses after process initialization; it cannot replace transport mid-attempt.
Ordinary startup uses real fetch. Mail capture and the public ingress probe keep
their separate existing resources. This permits authenticated TEST transport at
the resource edge without replacing business workers or copying credentials.

## Money journey qualification (LAUNCH-4)

CI walks one member's whole journey against a Stripe test world
(`features/billing/stripe-test-world.test-support.ts`): a stateful stand-in
for exactly the Stripe calls Daisy makes, at the vendor `fetch` boundary, so
the real SDK, Stripe's wire format, signed webhooks and Daisy's own readers
all run. It sells two plans, each with its own price, product and portal
configuration: Premium at exactly one seat, and a Club plan
([ADR 0148](../decisions/0148-club-seats.md)) at 1 to 200 seats, the seat count
the subscription item's quantity and each creation or renewal invoice one
non-prorated line of the seat price times the seats. An unmodelled call,
including a seat change on a live Club subscription, answers 404.

- `apps/web/integration/billing-member-journey.integration.ts` runs the real
  routes, the real billing loops and PostgreSQL, and asserts
  `/api/billing/settings` after each step: the offer, Checkout at USD 10 under
  `daisy_premium_monthly_usd_10`, Premium, renewal, a failed renewal in grace,
  recovery, cancel at period end, the period's end, the Portal, and closure:
  the subscription cancelled, a payment Stripe took after closure refunded
  once and in full, then the Stripe customer deleted. The world's periods last
  a minute, so each boundary is reached in real database time; Daisy verifies
  the price is monthly, not the period length.
- `apps/web/integration/billing-closure-cleanup.integration.ts` walks the
  other closure orderings. In LAUNCH-15.2, Stripe's retry is in flight at
  closure, so the renewal cannot be voided; it lands only after the cleanup
  has cancelled the subscription and begun its invoice pass, and the cleanup
  still refunds it in full and deletes the customer. In ISSUE-1588's two
  journeys, Stripe never collects the renewal: a draft at closure is finalized
  without collection and voided, an open one after a failed charge is voided,
  nothing is refunded and the customer is deleted. Every journey shares
  `billing-journey.test-support.ts` and must finish the cleanup within
  `CLEANS_UP_WITHIN_MS`.
- The Stripe test world models what those journeys rely on: finalizing an
  invoice creates its default payment (`open` until paid), cancelling a
  subscription turns off collection of its open and draft invoices, voiding
  cancels the default payment and is refused while a payment is applied or in
  flight (`beginCollection`).
- `apps/web/e2e/billing-journey.e2e.ts` (`playwright.billing.config.ts`, its
  own step in the browser job) runs the production server in launch
  configuration: Stripe configured with fixture values, `PREMIUM_BETA_GRANT`
  false, pricing-page and premium-checkout open. A member goes from /premium
  to Billing by a link, posts Get Premium, and the 303 to hosted Checkout is
  asked for under that document's CSP; the hosted step is taken in the world
  and the return page settles to Premium by itself. Manage billing reaches the
  Portal the same way, and cancelling there shows Premium cancelled.
- `apps/web/e2e/club-journey.e2e.ts` (the same run, with the Club price and
  portal configured and club-seats opened by the spec) walks a new organizer
  with no SQL in their half (LAUNCH-19.8): Start a club with three seats posts
  its server action, whose answer sends the page to hosted Checkout; the pay
  step is taken in the world, the club's billing page confirms the plan by
  itself at $30 a month (3 × $10) with its first invoice, and Seats sends an
  invitation.

What only real Stripe proves (its hosted pages and their URL shapes, the
Portal configuration, the webhook endpoint's event list, real renewal dates
and Stripe's customer emails) is the owner's numbered script on the owner
playtest page (LAUNCH-4.h1, LAUNCH-4.h2). Real renewal and failure are walked
on a real billing date: a Stripe test clock (or the Dashboard's Run simulation)
moves Stripe's time, not Daisy's, which reads validity at database time, so a
simulated renewal's period would read as not yet begun.

**Billing email.** Daisy sends no payment email. Stripe's customer emails are
the payment mail: receipts and refunds, failed card payments and upcoming
renewals, each switched on in the Stripe Dashboard per account. Daisy's own
mail about Premium is the trial-used offer (`premium_trial_used`,
[ADR 0958](../decisions/0958-one-email-per-moment.md)), which is a
notification, not a payment record. In test mode
Stripe sends no automatic receipt and sends failed-payment and renewal mail
only to a confirmed team-member address. The checkout confirmation's "A
receipt is on its way to your email" holds only while successful-payment
emails are on, which the production runbook's billing activation checks.
