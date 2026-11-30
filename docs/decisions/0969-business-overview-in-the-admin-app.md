# 0969: The business overview in the admin app

Status: accepted. The owner asked for the metrics and visibility needed to
make business decisions, shown in the admin app, and asked the builder to
decide on their behalf (2026-11-29). The point guard adopted it into the
launch epic (2026-11-30, slice business-overview, tasks LAUNCH-17 to
LAUNCH-17.6), which added §7 and §8. This applies
[ADR 0036](0036-privacy-by-design.md),
[ADR 0043](0043-no-admin-surface-in-participant-app.md),
[ADR 0077](0077-admin-app-architecture.md) and
[ADR 0079](0079-signed-internal-operator-api.md), and leaves
[ADR 0037](0037-error-tracking-and-product-analytics.md) unchanged. The
[runbook](../operations/business-overview.md) says how to read the page and
defines each measure.

## Context

PostgreSQL already holds the facts most business questions need: accounts,
beta decisions, onboarding answers, Rooms, Rounds and their seats,
subscriptions and purchases, reports. Nothing showed them. Product analytics
(ADR 0037) records six events for consenting browsers only, so it is a sample
and cannot answer "how many members completed a Round". The admin app showed
queues to work, never how the product was doing.

## Decision

### 1. Read the durable facts; collect nothing new

The overview is computed from rows the product already stores for its own
purposes. It adds no table, column, event, cookie, vendor or retention
period. It counts every account, so it does not depend on analytics consent,
and it is the authoritative count where PostHog is a sample.

### 2. Aggregates only

`@daisy/protocol/business-overview` is the whole contract. Every value is a
count, a sum, a median or an instant of the oldest waiting item. It carries
no account, actor, Round, customer or vendor identifier and no member text.
A format is named only when it is a catalog format; a custom format's name is
its author's text, so those are counted together as "Custom formats".

### 3. One signed read, one capability

`GET /operator/v1/business-overview?days=7|28|90` is a signed operator route
with its own capability, `business.overview.read`, on its own resource kind,
`business_overview`. The admin app gates it with its own action,
`business.read`, which only the owner role holds. It is a read: it writes no
receipt and joins no audit chain, like the other operator reads.

### 4. One snapshot

`readBusinessOverview` runs its statements in one read-only, repeatable-read
transaction on the control lane, so every section describes the same instant.
The window ends at the participant app's clock and is compared with the equal
window before it. The trend is twelve UTC weeks, Monday to Sunday.

### 5. The page says what needs a decision

The numbers alone do not tell the owner where to look. `businessSignals` is a
pure function from the overview to a short ordered list: `act` for what waits
on the owner or is losing people now, `watch` for a trend, `good` for a
result that held. A rule speaks only above a minimum number of cases
(`minimumBase`, five), and a change from a base below it is shown as a
difference, never a percentage, so a quiet week does not read as a crisis.

### 6. No history table

Trends are recomputed from the rows on each read. Where a source table is
purged by retention (watch history after a year, support messages after a
year, reports after their evidence period), the overview's reach ends with
it. A rollup table would be a new retention decision and is not made here.

### 7. The launch numbers are read through their owners

At launch the owner reads sign-ups, invitations sent and accepted, first
Rounds, free-trial use and Premium conversion, so the page shows them first,
under **Launch**. A measure another feature defines is read through that
feature's own spelling, never re-spelled here:

- Invitations (ADR 0962) are `memberInvitationCountsSql` in
  `packages/db/src/member-invitations.ts`: of the invitations sent in a
  window, how many were accepted and how many of those people reached a first
  Round. The Accounts summary reads the same function for its 30 days.
- A free-trial use (ADR 0941) is `freeTrialUse` beside `freeTrialHeld`: held
  from the lifetime source, in a holding state. Use of every kind counts only
  holding states, so an abandoned Round's given-back reservation is not use.
- A first Round is a member's first seat in any Round, by when that Round
  started. Trial-to-Premium conversion is a cohort: the members whose first
  trial use fell in the window, and of them those who bought a Premium
  subscription afterwards and paid its first period. Premium and Club plans
  bought are counted apart.
- A renewal Stripe has not yet collected (`renewal_due`, LAUNCH-4.11) still
  counts as paying, as access does.

### 8. The privacy notice names the purpose

Counting members' rows to see how the service is used is a purpose of its
own, under legitimate interest. The served privacy notice names it among the
legitimate interests, and the record of processing says the same.

## Consequences

- The owner sees activation, retention, Round health, revenue, feature use,
  stated demand and report load on one page, for every account.
- Each read scans the aggregated tables. At beta scale that is milliseconds;
  the control lane's statement bound caps it. If it grows slow, the answer is
  a rollup with its own retention decision, not a wider timeout.
- What the stored facts cannot answer stays unanswered: where a sign-up came
  from, which onboarding step a member left at, why a subscriber cancelled,
  and whether a Round was worth having. Each needs new collection and its own
  decision.
