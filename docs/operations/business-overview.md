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
  least five cases behind it. The funnel, returning-debater, invitation and
  free-trial signals speak only on the 28 and 90 day windows: a week is too
  short to judge any of them.
- **Launch.** Near the top: sign-ups, invitations sent and what came of
  them, first Rounds, the free trial and Premium bought. At launch an
  invitation is the only way in (ADR 0962), so this is the growth loop.
- **Changes.** An arrow, then a percentage. Where the earlier window held
  fewer than five, the change is a plain difference (`+3`), because a
  percentage of a tiny base misleads. `new` means the earlier window had
  none.
- **The hollow bar** in each weekly chart is the week in progress. Read the
  trend from the solid bars.

## Definitions

| Measure                          | Counts                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New accounts                     | Accounts created in the window, including any erased since                                                                                                                                                                                                                                                                                                                                    |
| Activation funnel                | The accounts created in the window, and how many reached each step by now. A recent sign-up has had less time, so compare funnels of the same window length                                                                                                                                                                                                                                   |
| Claimed a username               | The account has a beta access row                                                                                                                                                                                                                                                                                                                                                             |
| Approved and median wait         | Beta approvals the owner made in the window from the admin app, and the median hours from request to each of the owner's decisions. An admission by a member's invitation or a preapproval claim is not the owner's decision and is not counted. The funnel's "Approved" step counts every approved account, however it was admitted                                                          |
| Took a seat                      | The member holds any seat in any Round. Completed Rounds count distinct Rounds: a judge who leaves and returns holds two seats in one                                                                                                                                                                                                                                                         |
| Invitations                      | Member invitations sent in the window (ADR 0962); of those, how many were accepted and how many of those people now hold a seat in any Round, even one that never started (the invitation feature's own rule, which also gives the inviter's place back). The invitation feature's own counts, the same the Accounts summary shows for 30 days                                                |
| Members who debated              | Distinct human members in a side or speaker seat of a Round that started in the window. Bots are excluded                                                                                                                                                                                                                                                                                     |
| Members who watched              | Distinct members whose latest visit to a watched Round falls in the window. Watch history keeps one visit per Round, so a rewatch moves the member into the later window                                                                                                                                                                                                                      |
| Debaters who came back           | Of the members who debated in the window before, those who debated again in this one                                                                                                                                                                                                                                                                                                          |
| First Rounds                     | Members whose first seat in any Round that started (debater, judge or moderator; bots excluded) was in a Round that started in the window                                                                                                                                                                                                                                                     |
| Rounds started                   | Rounds whose speech clock started in the window                                                                                                                                                                                                                                                                                                                                               |
| Completed and abandoned          | Rounds that ended in the window, by how they ended. Completed means a result; a Round the platform ended for lost speech is stored completed with no outcome and is counted only under "Ended by the platform". Abandoned is a started debate the debaters left; a Round abandoned in its opening never started and is not counted. "Reached a result" is completed over all three            |
| Ended by the platform            | Rounds the platform ended: it did not recover in time, or too much speech was lost                                                                                                                                                                                                                                                                                                            |
| Rooms                            | Rooms created in the window; of those, how many started a Round whose clock started, and how many closed without one                                                                                                                                                                                                                                                                          |
| Monthly recurring revenue        | The price of every subscription that is paying now, in US cents: the owner's latest subscription, its lifecycle not ended, and either its paid period covering the moment of the read or its renewal due and not yet collected (LAUNCH-4.11). A Club plan counts its price times its seats. A cancelled subscription stops counting at once. Stripe is the record of money received           |
| Premium and Club plans bought    | Subscriptions bought in the window whose first period was paid, member Premium apart from Club plans. A later cancellation does not remove one                                                                                                                                                                                                                                                |
| Not renewing                     | Paid subscriptions whose renewal is off                                                                                                                                                                                                                                                                                                                                                       |
| Past due                         | Latest subscriptions whose renewal payment failed and whose lifecycle has not ended                                                                                                                                                                                                                                                                                                           |
| Checkouts                        | Checkouts opened in the window, and those of them that completed. Every money measure counts only the deployment's own Stripe mode (test on staging, live in production)                                                                                                                                                                                                                      |
| Refunded                         | Refunds the vendor confirmed, by when Daisy admitted them                                                                                                                                                                                                                                                                                                                                     |
| What gets used                   | AI use by kind that still counts (a reservation given back, as when a Round is abandoned before its use, is not use); recordings made in the window, by when they began, that are ready now; challenges accepted, by when the accepted challenge's Room opened (a declined, cancelled or expired challenge is deleted, so sends are not counted); friendships, follows and audience reactions |
| Free trial used                  | Free-trial uses (ADR 0941) that still count, by kind and by when they were reserved. A use given back is not counted                                                                                                                                                                                                                                                                          |
| Started the free trial           | Members whose first free-trial use that still counts fell in the window                                                                                                                                                                                                                                                                                                                       |
| Trial members who bought Premium | Of the members who started the free trial in the window, those who have since bought a Premium subscription and paid its first period                                                                                                                                                                                                                                                         |
| What people came for             | Onboarding answers of every member who gave at least one, across all time; a member who skipped is not counted. A member may pick several interests and topics                                                                                                                                                                                                                                |
| Reports                          | Member reports filed and closed in the window, the queue now, and the median time from filing to closing                                                                                                                                                                                                                                                                                      |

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
