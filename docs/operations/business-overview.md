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

| Measure                   | Counts                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New accounts              | Accounts created in the window, including any erased since                                                                                                                                                                                                                                                                                                                               |
| Activation funnel         | The accounts created in the window, and how many reached each step by now. A recent sign-up has had less time, so compare funnels of the same window length                                                                                                                                                                                                                              |
| Claimed a username        | The account has a beta access row                                                                                                                                                                                                                                                                                                                                                        |
| Took a seat               | The member holds any seat in any Round                                                                                                                                                                                                                                                                                                                                                   |
| Members who debated       | Distinct human members in a side or speaker seat of a Round that started in the window. Bots are excluded                                                                                                                                                                                                                                                                                |
| Members who watched       | Distinct members whose latest visit to a watched Round falls in the window. Watch history keeps one visit per Round, so a rewatch moves the member into the later window                                                                                                                                                                                                                 |
| Debaters who came back    | Of the members who debated in the window before, those who debated again in this one                                                                                                                                                                                                                                                                                                     |
| Rounds started            | Rounds whose speech clock started in the window                                                                                                                                                                                                                                                                                                                                          |
| Completed and abandoned   | Rounds that ended in the window, by how they ended. "Reached a result" is completed over both                                                                                                                                                                                                                                                                                            |
| Ended by the platform     | Rounds the platform ended: it did not recover in time, or too much speech was lost                                                                                                                                                                                                                                                                                                       |
| Rooms                     | Rooms created in the window; of those, how many started a Round and how many closed without one                                                                                                                                                                                                                                                                                          |
| Monthly recurring revenue | The price of every subscription that is paying now, in US cents: the owner's latest subscription, its lifecycle not ended, and its paid period covering the moment of the read. A Club plan counts its price times its seats. A cancelled subscription stops counting at once, and a renewal the vendor has not yet confirmed leaves a short gap. Stripe is the record of money received |
| Not renewing              | Paid subscriptions whose renewal is off                                                                                                                                                                                                                                                                                                                                                  |
| Past due                  | Latest subscriptions whose renewal payment failed and whose lifecycle has not ended                                                                                                                                                                                                                                                                                                      |
| Checkouts                 | Checkouts opened in the window, and those of them that completed                                                                                                                                                                                                                                                                                                                         |
| Refunded                  | Refunds the vendor confirmed, by when Daisy admitted them                                                                                                                                                                                                                                                                                                                                |
| What gets used            | AI usage reservations by kind, recordings that became ready, challenges, friendships, follows and audience reactions                                                                                                                                                                                                                                                                     |
| What people came for      | Onboarding answers of every member who gave them, across all time. A member may pick several interests and topics                                                                                                                                                                                                                                                                        |
| Reports                   | Member reports filed and closed in the window, the queue now, and the median time from filing to closing                                                                                                                                                                                                                                                                                 |

## What it cannot tell you

These need new collection, and each is its own decision:

- where a sign-up came from (no source is stored);
- which onboarding step a member stopped at (only the finish is stored);
- why a subscriber turned renewal off;
- whether a Round or an AI judgment was any good (nobody is asked).

Trends reach only as far back as the source rows. Watch history and support
messages are purged after a year; reports after their evidence period.

## Decisions

Why the page reads stored facts, carries aggregates only, has its own signed
read and keeps no history table is recorded in
[ADR 0969](../decisions/0969-business-overview-in-the-admin-app.md).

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
