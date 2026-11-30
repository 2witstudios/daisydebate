# 0946: The business overview in the admin app

Status: accepted. The owner asked for the metrics and visibility needed to
make business decisions, shown in the admin app, and asked the builder to
decide on their behalf (2026-11-29). This applies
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
