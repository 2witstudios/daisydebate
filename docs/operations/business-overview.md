# Business overview

The admin app's **Business** page shows how the product is doing, from the
facts PostgreSQL already holds. It counts every account. [Product analytics](product-analytics.md) is a
consented sample and answers different questions (page areas, playback
quality).

Open it at `/business` in the [private admin app](private-admin.md). Only the
owner role may read it.

## How to read it

- **Window.** 7, 28 or 90 days ending now, each compared with the equal
  window before it. Times are UTC.
- **What needs a decision.** A short list derived from the numbers below it.
  `Act` waits on the owner or is losing people now. `Watch` is a trend.
  `Going well` is a result that held. Nothing is listed until there are at
  least five cases behind it. The funnel and returning-debater signals speak
  only on the 28 and 90 day windows: a week is too short to judge either.
- **Changes.** An arrow, then a percentage. Where the earlier window held
  fewer than five, the change is a plain difference (`+3`), because a
  percentage of a tiny base misleads. `new` means the earlier window had
  none.
- **The hollow bar** in each weekly chart is the week in progress. Read the
  trend from the solid bars.

## Definitions

| Measure                   | Counts                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| New accounts              | Accounts created in the window, including any erased since                                                                                                               |
| Activation funnel         | The accounts created in the window, and how many reached each step by now. A recent sign-up has had less time, so compare funnels of the same window length              |
| Claimed a username        | The account has a beta access row                                                                                                                                        |
| Took a seat               | The member holds any seat in any Round                                                                                                                                   |
| Members who debated       | Distinct human members in a side or speaker seat of a Round that started in the window. Bots are excluded                                                                |
| Members who watched       | Distinct members whose latest visit to a watched Round falls in the window. Watch history keeps one visit per Round, so a rewatch moves the member into the later window |
| Debaters who came back    | Of the members who debated in the window before, those who debated again in this one                                                                                     |
| Rounds started            | Rounds whose speech clock started in the window                                                                                                                          |
| Completed and abandoned   | Rounds that ended in the window, by how they ended. "Reached a result" is completed over both                                                                            |
| Ended by the platform     | Rounds the platform ended: it did not recover in time, or too much speech was lost                                                                                       |
| Rooms                     | Rooms created in the window; of those, how many started a Round and how many closed without one                                                                          |
| Monthly recurring revenue | The price of every current, paid subscription, in US cents; a Club plan counts its price times its seats. Stripe is the record of money received                         |
| Not renewing              | Paid subscriptions whose renewal is off                                                                                                                                  |
| Past due                  | Current subscriptions whose renewal payment failed                                                                                                                       |
| Checkouts                 | Checkouts opened in the window, and those of them that completed                                                                                                         |
| Refunded                  | Refunds the vendor confirmed, by when Daisy admitted them                                                                                                                |
| What gets used            | AI usage reservations by kind, recordings that became ready, challenges, friendships, follows and audience reactions                                                     |
| What people came for      | Onboarding answers of every member who gave them, across all time. A member may pick several interests and topics                                                        |
| Reports                   | Member reports filed and closed in the window, the queue now, and the median time from filing to closing                                                                 |

## What it cannot tell you

These need new collection, and each is its own decision:

- where a sign-up came from (no source is stored);
- which onboarding step a member stopped at (only the finish is stored);
- why a subscriber turned renewal off;
- whether a Round or an AI judgment was any good (nobody is asked).

Trends reach only as far back as the source rows. Watch history and support
messages are purged after a year; reports after their evidence period.

## Decisions

The owner asked for the metrics needed to make business decisions, shown in
the admin app, and asked the builder to decide on their behalf (2026-11-29).
These are those decisions. They apply
[ADR 0036](../decisions/0036-privacy-by-design.md),
[ADR 0043](../decisions/0043-no-admin-surface-in-participant-app.md),
[ADR 0077](../decisions/0077-admin-app-architecture.md) and
[ADR 0079](../decisions/0079-signed-internal-operator-api.md), and leave
[ADR 0037](../decisions/0037-error-tracking-and-product-analytics.md) unchanged.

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

### Consequences

- The owner sees activation, retention, Round health, revenue, feature use,
  stated demand and report load on one page, for every account.
- Each read scans the aggregated tables. At beta scale that is milliseconds;
  the control lane's statement bound caps it. If it grows slow, the answer is
  a rollup with its own retention decision, not a wider timeout.
- What the stored facts cannot answer stays unanswered: where a sign-up came
  from, which onboarding step a member left at, why a subscriber cancelled,
  and whether a Round was worth having. Each needs new collection and its own
  decision.

## Where it lives

| Part                | Home                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------ |
| Contract            | `packages/protocol/src/business-overview.ts`                                         |
| Query               | `packages/db/src/business-overview.ts`                                               |
| Signed route        | `GET /operator/v1/business-overview`, `apps/web/src/features/operator-api/router.ts` |
| Signals and wording | `apps/admin/src/features/business/`                                                  |
| Page                | `apps/admin/src/app/business/`                                                       |

To add a measure: add it to the contract, the query and its integration
suite, then show it. Keep it an aggregate; the contract refuses anything
else by having nowhere to put it.
