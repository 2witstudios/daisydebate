import { addMs } from '@daisy/clock';
import type { SQL } from 'bun';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { requireTestServices } from '@daisy/config';
import { resolveRoomConfiguration } from '@daisy/debate-engine';
import { createId } from '@paralleldrive/cuid2';
import { oneOnOneDefinition, oneOnOneSettings } from '../src/reference-formats';
import { settleCandidateRefund } from './billing-cleanup-refund.test-support';
import { withBillingRefunds } from './billing-refunds.test-support';
import { withDatabase, withFixture, type Fixture } from './constraint-helpers';

setupRitewayBun();

const { databaseUrl: url } = requireTestServices(process.env);

/**
 * Every fixture row sits in early 2003, where no other suite writes, so the
 * windowed counts below are this file's rows alone. The 28 days to 1 March
 * are the window; the 28 before them, from 4 January, the comparison.
 */
const now = '2003-03-01T00:00:00.000Z';
const read = () =>
  withDatabase(url, (database) =>
    database.readBusinessOverview({ now, days: 28, billingMode: 'test' }),
  );

const account = async (fixture: Fixture, createdAt: string) => {
  const id = createId();
  await fixture.insert('users', {
    id,
    username: `b-${id}`,
    created_at: createdAt,
  });
  return id;
};

/**
 * The one Stripe customer of a member or a club, in `mode`. A subscription
 * counts only in its owner's customer's mode; the reads give test.
 */
const customer = async (
  fixture: Fixture,
  owner: { readonly user: string } | { readonly club: string },
  mode: 'test' | 'live' = 'test',
) => {
  const id = createId();
  const at = '2000-01-01T00:00:00.000Z';
  const synchronization = JSON.stringify({
    kind: 'pending',
    revision: 1,
    requestedAt: at,
    retryAt: at,
  });
  await fixture.sql`insert into billing_customers
    (id, user_id, organization_id, vendor_customer_id, mode, created_at, synchronization)
    values (${id}, ${'user' in owner ? owner.user : null}, ${'club' in owner ? owner.club : null},
      ${`cus_${id}`}, ${mode}, ${at}, ${synchronization}::text::jsonb)`;
  return id;
};

describe('the business overview (docs/operations/business-overview.md)', () => {
  test('counts a window and the one before it from stored facts', async () => {
    await withFixture(url, async (fixture) => {
      const before = await read();
      const [ada, bo, cy] = [
        await account(fixture, '2003-02-10T08:00:00.000Z'),
        await account(fixture, '2003-02-10T09:00:00.000Z'),
        await account(fixture, '2003-02-11T09:00:00.000Z'),
      ];
      const dee = await account(fixture, '2003-01-15T09:00:00.000Z');
      // The owner approved Ada; Cy came in by a member's invitation.
      await fixture.sql`insert into account_beta_access (user_id, state, requested_at, decided_at, provenance)
        values (${ada}, 'approved', '2003-02-10T08:00:00Z', '2003-02-10T18:00:00Z', 'signup'),
          (${bo}, 'pending', '2003-02-10T09:00:00Z', null, 'signup'),
          (${cy}, 'approved', '2003-02-11T09:00:00Z', '2003-02-11T09:05:00Z', 'signup')`;
      await fixture.sql`insert into account_access_events (id, user_id, from_state, to_state, revision, principal, created_at)
        values (${createId()}, ${ada}, 'pending', 'approved', 2, ${`operator:owner/${'o'.repeat(24)}`}, '2003-02-10T18:00:00Z'),
          (${createId()}, ${cy}, 'pending', 'approved', 2, ${`invitation:${'i'.repeat(24)}`}, '2003-02-11T09:05:00Z')`;
      await fixture.sql`insert into member_onboarding (user_id, experience, completed_at)
        values (${ada}, 'new', '2003-02-12T08:00:00Z')`;
      await fixture.sql`insert into member_interests (user_id, interest) values (${ada}, 'debate')`;
      const adaActor = await fixture.actor(ada);
      const deeActor = await fixture.actor(dee);
      const formatId = await fixture.format();
      await fixture.roundWithCast(
        {
          format_id: formatId,
          status: 'completed',
          started_at: '2003-01-20T10:00:00.000Z',
          completed_at: '2003-01-20T10:30:00.000Z',
        },
        [{ seat: 'speaker', actorId: deeActor }],
      );
      await fixture.roundWithCast(
        {
          format_id: formatId,
          status: 'completed',
          started_at: '2003-02-15T10:00:00.000Z',
          completed_at: '2003-02-15T10:40:00.000Z',
        },
        [
          { seat: 'speaker', actorId: adaActor },
          { seat: 'speaker', slot: 1, actorId: deeActor },
        ],
      );
      await fixture.roundWithCast(
        {
          format_id: formatId,
          status: 'abandoned',
          completed_at: '2003-02-16T10:00:00.000Z',
        },
        [{ seat: 'speaker', actorId: adaActor }],
      );
      const after = await read();
      assert({
        given: 'three sign-ups in the window and one in the window before',
        should:
          'compare the two windows and count the new accounts in the total',
        actual: [
          after.accounts.signedUp,
          after.accounts.total - before.accounts.total,
        ],
        expected: [{ current: 3, previous: 1 }, 4],
      });
      assert({
        given: 'a cohort where one account was approved, onboarded and debated',
        should: 'count each step the cohort reached',
        actual: after.activation,
        expected: {
          signedUp: 3,
          claimedUsername: 3,
          approved: 2,
          onboarded: 1,
          seated: 1,
          completedRound: 1,
          completedSecondRound: 0,
        },
      });
      assert({
        given:
          'one request the owner approved ten hours after it was made, one admitted by an invitation, and one waiting',
        should:
          "report the owner's approval and median wait alone, and one more pending",
        actual: [
          after.beta.approved,
          after.beta.medianDecisionHours,
          after.beta.pending - before.beta.pending,
        ],
        expected: [{ current: 1, previous: 0 }, 10, 1],
      });
      assert({
        given: 'a debater from the window before who debated again',
        should:
          'count distinct debaters in each window, the one who returned, and each first Round in the window it started',
        actual: after.people,
        expected: {
          debaters: { current: 2, previous: 1 },
          judges: { current: 0, previous: 0 },
          firstRound: { current: 1, previous: 1 },
          spectators: { current: 0, previous: 0 },
          returning: { previousDebaters: 1, returned: 1 },
        },
      });
      assert({
        given:
          'a 40 minute completed Round and one abandoned before it started, in the window',
        should:
          'count the result, the median length and the unnamed custom format, and no debate left',
        actual: {
          started: after.rounds.started,
          completed: after.rounds.completed,
          abandoned: after.rounds.abandoned,
          casual: after.rounds.casual,
          medianMinutes: after.rounds.medianMinutes,
          formats: after.rounds.formats,
        },
        expected: {
          started: { current: 1, previous: 1 },
          completed: { current: 1, previous: 1 },
          // Ada's abandoned Round never started: it is not a debate left.
          abandoned: { current: 0, previous: 0 },
          casual: { current: 1, previous: 1 },
          medianMinutes: 40,
          formats: [{ name: 'Custom formats', completed: 1 }],
        },
      });
      assert({
        given: 'activity in the week of Monday 10 February',
        should: 'place it in that week of the twelve-week trend',
        actual: after.weeks.at(-3),
        expected: {
          weekStart: '2003-02-10T00:00:00.000Z',
          signups: 3,
          activeDebaters: 2,
          spectators: 0,
          roundsCompleted: 1,
          roundsAbandoned: 0,
        },
      });
      assert({
        given: 'one onboarding answer',
        should: 'add it to the demand tallies',
        actual: [
          after.demand.answered - before.demand.answered,
          after.demand.interests.find((row) => row.choice === 'debate')!
            .accounts -
            before.demand.interests.find((row) => row.choice === 'debate')!
              .accounts,
        ],
        expected: [1, 1],
      });
    });
  });

  test('counts activity, money, feature use and reports', async () => {
    // A second quiet period, clear of the first test's rows.
    const at = (day: number, hour = 12, minute = 0) =>
      `2004-02-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
    const readAt = () =>
      withDatabase(url, (database) =>
        database.readBusinessOverview({
          now: '2004-03-01T00:00:00.000Z',
          days: 28,
          billingMode: 'test',
        }),
      );
    await withFixture(url, async (fixture) => {
      const before = await readAt();
      const [ada, bo] = [await fixture.user(), await fixture.user()];
      const [adaActor, boActor] = [
        await fixture.actor(ada),
        await fixture.actor(bo),
      ];
      const botActor = createId();
      await fixture.insert('actors', { id: botActor, kind: 'bot' });
      const formatId = await fixture.format();

      const played = await fixture.roundWithCast(
        {
          format_id: formatId,
          status: 'completed',
          started_at: at(10, 10),
          completed_at: at(10, 11),
        },
        [
          { seat: 'speaker', actorId: adaActor },
          { seat: 'speaker', slot: 1, actorId: botActor },
        ],
      );
      const lost = await fixture.roundWithCast(
        {
          format_id: formatId,
          status: 'abandoned',
          started_at: at(11, 10),
          completed_at: at(11, 11),
        },
        [{ seat: 'speaker', actorId: boActor }],
      );
      // Set once the Round is abandoned: the ending needs that status.
      await fixture.sql`update rounds set platform_ending = 'recovery_bound' where id = ${lost.id}`;
      await fixture.insert('round_incidents', {
        id: createId(),
        round_id: lost.id,
        cause: 'vendor_unreachable',
        detected_at: at(11, 10),
        ended_at: at(11, 11),
      });
      // A debate the platform ended for lost speech: completed, no result.
      const shortfall = await fixture.roundWithCast(
        {
          format_id: formatId,
          status: 'completed',
          started_at: at(10, 14),
          completed_at: at(10, 14, 20),
        },
        [{ seat: 'speaker', actorId: adaActor }],
      );
      await fixture.sql`update rounds set platform_ending = 'capture_shortfall' where id = ${shortfall.id}`;
      await fixture.room(adaActor, formatId, {
        created_at: at(5),
        status: 'closed',
      });
      // A closed Room whose only Round was abandoned before its clock started.
      const emptied = await fixture.room(boActor, formatId, {
        created_at: at(7),
        status: 'closed',
      });
      await fixture.roundWithCast(
        {
          format_id: formatId,
          room_id: emptied,
          status: 'abandoned',
          completed_at: at(7, 13),
        },
        [{ seat: 'speaker', actorId: boActor }],
      );
      await fixture.room(boActor, formatId, { created_at: at(6) });
      await fixture.sql`insert into watch_history (user_id, round_id, watched_at)
        values (${bo}, ${played.id}, ${at(12)})`;
      await fixture.sql`insert into recordings (id, round_id, recording_class, eligibility, status, lifecycle, created_at)
        values (${createId()}, ${played.id}, 'casual', ${{ kind: 'casual_opted_in', hostActorId: adaActor }}, 'ready', ${{ status: 'ready' }}, ${at(10, 12)})`;
      await fixture.sql`insert into audience_reactions (id, round_id, user_id, kind, spaced_at, created_at)
        values (${createId()}, ${played.id}, ${bo}, 'sharp_point', ${at(10, 10)}, ${at(10, 10)})`;
      await fixture.sql`insert into debater_follows (follower_user_id, debater_actor_id, created_at)
        values (${bo}, ${adaActor}, ${at(13)})`;
      await fixture.insert('usage_reservations', {
        id: createId(),
        actor_id: adaActor,
        round_id: played.id,
        kind: 'ai_round',
        source: { kind: 'lifetime' },
        state: {
          kind: 'delivered',
          countedAt: at(10, 10),
          countBasis: 'dispatch_record',
        },
        reserved_at: at(10, 10),
      });
      // Bo's free AI judge was given back when the Round was abandoned; the
      // free Round analysis that followed still counts.
      await fixture.insert('usage_reservations', {
        id: createId(),
        actor_id: boActor,
        round_id: lost.id,
        kind: 'casual_ai_judge',
        source: { kind: 'lifetime' },
        state: { kind: 'released', releasedAt: at(11, 11) },
        reserved_at: at(11, 10),
      });
      await fixture.insert('usage_reservations', {
        id: createId(),
        actor_id: boActor,
        round_id: lost.id,
        kind: 'round_analysis',
        source: { kind: 'lifetime' },
        state: {
          kind: 'delivered',
          countedAt: at(11, 12),
          countBasis: 'dispatch_record',
        },
        reserved_at: at(11, 12),
      });
      // Bo bought Premium after the trial, paid, then cancelled it.
      const converted = createId();
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, amount_minor, observed_at, created_at)
        values (${converted}, ${bo}, ${`sub_${converted}`}, ${{
          lifecycle: 'canceled',
          settlement: {
            kind: 'paid',
            invoiceId: 'in_business_overview_converted',
            period: {
              subscriptionId: converted,
              startsAt: at(14),
              endsAt: '2004-03-14T12:00:00.000Z',
            },
          },
        }}, true, 1000, ${at(14)}, ${at(14)})`;
      // Ada opened a second Premium after her trial and never paid for it.
      const abandonedPremium = createId();
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, amount_minor, observed_at, created_at)
        values (${abandonedPremium}, ${ada}, ${`sub_${abandonedPremium}`}, ${{
          lifecycle: 'incomplete',
          settlement: { kind: 'unpaid' },
        }}, false, 1000, ${at(15)}, ${at(15)})`;

      const subscriptionId = createId();
      const evidence = {
        lifecycle: 'active',
        settlement: {
          kind: 'paid',
          invoiceId: 'in_business_overview',
          period: {
            subscriptionId,
            startsAt: at(3),
            endsAt: '2004-03-20T12:00:00.000Z',
          },
        },
      };
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, renewal_off, amount_minor, observed_at, created_at)
        values (${subscriptionId}, ${ada}, ${`sub_${subscriptionId}`}, ${evidence}, true, true, 1200, ${at(3)}, ${at(3)})`;
      const customers = [
        await customer(fixture, { user: ada }),
        await customer(fixture, { user: bo }),
      ];
      // A checkout in Stripe's other mode is another deployment's money.
      const elsewhere = await fixture.user();
      const liveCheckout = createId();
      await fixture.sql`insert into billing_purchases (id, user_id, mode, price_id, return_origin, admitted_at, state)
        values (${liveCheckout}, ${elsewhere}, 'live', 'price_overview', 'https://daisy.example', ${at(6)}, '{"kind":"admitted"}'::jsonb)`;
      // A paying Premium in live mode, beside this deployment's test mode.
      customers.push(await customer(fixture, { user: elsewhere }, 'live'));
      const otherMode = createId();
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, amount_minor, observed_at, created_at)
        values (${otherMode}, ${elsewhere}, ${`sub_${otherMode}`}, ${{
          lifecycle: 'active',
          settlement: {
            kind: 'paid',
            invoiceId: 'in_business_overview_live',
            period: {
              subscriptionId: otherMode,
              startsAt: at(9),
              endsAt: '2004-03-20T12:00:00.000Z',
            },
          },
        }}, true, 1000, ${at(9)}, ${at(9)})`;
      // One open checkout at a time per account.
      for (const [day, buyer] of [
        [4, ada],
        [5, bo],
      ] as const) {
        const purchaseId = createId();
        await fixture.sql`insert into billing_purchases (id, user_id, mode, price_id, return_origin, admitted_at, state)
          values (${purchaseId}, ${buyer}, 'test', 'price_overview', 'https://daisy.example', ${at(day)}, '{"kind":"admitted"}'::jsonb)`;
      }

      await fixture.sql`insert into reports (id, reporter_actor_id, subject_actor_id, reason, surface, created_at, closed_at, outcome, operator_ref, purge_after)
        values (${createId()}, ${adaActor}, ${boActor}, 'spam', 'people', ${at(2, 0)}, ${at(2, 12)}, 'dismissed', ${'o'.repeat(24)}, ${at(28)}),
          (${createId()}, ${boActor}, ${adaActor}, 'harassment', 'people', ${at(20)}, null, null, null, null)`;
      const messageId = createId();
      await fixture.sql`insert into support_messages (id, form_id, fields_digest, topic, message, reply_email, member_user_id, next_attempt_at, created_at)
        values (${messageId}, ${messageId}, ${'a'.repeat(64)}, 'problem', 'It froze.', 'sam@example.test', ${ada}, ${at(8)}, ${at(8)})`;

      // Rows written past the fixture go before its purge, even when the read
      // fails: several restrict the Rounds and accounts it deletes.
      const after = await readAt().finally(async () => {
        await fixture.sql`delete from recordings where round_id = ${played.id}`;
        await fixture.sql`delete from reports where reporter_actor_id in (${adaActor}, ${boActor})`;
        await fixture.sql`delete from billing_purchases where user_id in (${ada}, ${bo}, ${elsewhere})`;
        await fixture.sql`delete from billing_subscriptions where id in (${subscriptionId}, ${converted}, ${abandonedPremium}, ${otherMode})`;
        await fixture.sql`delete from billing_customers where id in ${fixture.sql(customers)}`;
        await fixture.sql`delete from support_messages where id = ${messageId}`;
      });
      assert({
        given: 'two members and a bot debating, and a member who watched',
        should: 'count the humans by what they did and leave the bot out',
        actual: [
          after.people.debaters,
          after.people.judges,
          after.people.spectators,
        ],
        expected: [
          { current: 2, previous: 0 },
          { current: 0, previous: 0 },
          { current: 1, previous: 0 },
        ],
      });
      assert({
        given:
          'a Round with a bot seated, one the platform abandoned after an incident, and one it ended for lost speech',
        should:
          "count each of them once, the platform's endings apart from results and from debates the debaters left",
        actual: [
          after.rounds.withBot,
          after.rounds.platformEnded,
          after.rounds.incidents,
          after.rounds.abandoned,
          after.rounds.completed,
          after.rounds.medianMinutes,
          after.weeks.find(
            (week) => week.weekStart === '2004-02-09T00:00:00.000Z',
          )?.roundsCompleted,
        ],
        expected: [
          { current: 1, previous: 0 },
          { current: 2, previous: 0 },
          { current: 1, previous: 0 },
          { current: 0, previous: 0 },
          { current: 1, previous: 0 },
          60,
          1,
        ],
      });
      assert({
        given:
          'three new Rooms: one closed with no Round, one closed whose Round was abandoned before it started, and one open',
        should:
          'count all three created, none started and both closed ones as closed unstarted',
        actual: after.rounds.rooms,
        expected: {
          created: { current: 3, previous: 0 },
          started: 0,
          closedUnstarted: 2,
        },
      });
      assert({
        given:
          'one paid Premium subscription with renewal off, one bought and cancelled, one never paid, and two open checkouts, beside a live-mode Premium and checkout',
        should:
          'add only the paying one to revenue and standing, count the two paid ones as Premium started, and the checkouts as not completed',
        actual: [
          after.revenue.mrrMinor - before.revenue.mrrMinor,
          after.revenue.premium.active - before.revenue.premium.active,
          after.revenue.premium.renewalOff - before.revenue.premium.renewalOff,
          after.revenue.premiumStarted,
          after.revenue.checkoutsStarted,
          after.revenue.checkoutsCompleted,
        ],
        expected: [
          1200,
          1,
          1,
          { current: 2, previous: 0 },
          { current: 2, previous: 0 },
          { current: 0, previous: 0 },
        ],
      });
      assert({
        given:
          'one bot practice Round, a Round analysis, an AI judge given back, a ready recording, a follow and a reaction',
        should:
          'count each use that still holds once, the given-back one and the unused ones as zero',
        actual: [
          after.features.usage,
          after.features.recordingsReady,
          after.features.follows,
          after.features.reactions,
        ],
        expected: [
          [
            { kind: 'ai_round', reservations: { current: 1, previous: 0 } },
            {
              kind: 'casual_ai_judge',
              reservations: { current: 0, previous: 0 },
            },
            {
              kind: 'round_analysis',
              reservations: { current: 1, previous: 0 },
            },
          ],
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
        ],
      });
      assert({
        given:
          'two members on the free trial, one of whom bought Premium after it, one who opened Premium after it and never paid, and a trial use given back',
        should:
          'count the uses that hold by kind, both members, and the one who subscribed',
        actual: after.freeTrial,
        expected: {
          usage: [
            { kind: 'ai_round', used: { current: 1, previous: 0 } },
            { kind: 'casual_ai_judge', used: { current: 0, previous: 0 } },
            { kind: 'round_analysis', used: { current: 1, previous: 0 } },
          ],
          members: { current: 2, previous: 0 },
          subscribed: { current: 1, previous: 0 },
        },
      });
      assert({
        given: 'two members whose first Rounds started in the window',
        should: 'count each first Round once',
        actual: after.people.firstRound,
        expected: { current: 2, previous: 0 },
      });
      assert({
        given:
          'a report closed twelve hours after filing, one still open, and a support problem',
        should:
          'count them, the median close time, the reasons and the message',
        actual: [
          after.trust.opened,
          after.trust.closed,
          after.trust.medianCloseHours,
          after.trust.openNow - before.trust.openNow,
          after.trust.reasons.filter((row) => row.reports > 0),
          after.demand.support.find((row) => row.topic === 'problem')?.messages,
        ],
        expected: [
          { current: 2, previous: 0 },
          { current: 1, previous: 0 },
          12,
          1,
          [
            { reason: 'harassment', reports: 1 },
            { reason: 'spam', reports: 1 },
          ],
          { current: 1, previous: 0 },
        ],
      });
    });
  });

  test('counts plans, failed renewals, paid checkouts and the social loop', async () => {
    const at = (day: number, hour = 12) =>
      `2005-02-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
    const readAt = () =>
      withDatabase(url, (database) =>
        database.readBusinessOverview({
          now: '2005-03-01T00:00:00.000Z',
          days: 28,
          billingMode: 'test',
        }),
      );
    await withFixture(url, async (fixture) => {
      const before = await readAt();
      const [ada, bo] = [await fixture.user(), await fixture.user()];
      const [adaActor, boActor] = [
        await fixture.actor(ada),
        await fixture.actor(bo),
      ];
      const [low, high] = [adaActor, boActor].sort();
      /** A period from a February day to an instant; `beyond` ends past the read. */
      const beyond = '2005-03-20T12:00:00.000Z';
      const period = (
        subscriptionId: string,
        from: number,
        endsAt: string,
      ) => ({
        subscriptionId,
        startsAt: at(from),
        endsAt,
      });

      // A Club plan of six seats at $10 a seat.
      const clubId = createId();
      await fixture.sql`insert into organizations (id, kind, name, handle, owner_user_id)
        values (${clubId}, 'school', 'Northside Debate', ${`club-${clubId}`}, ${ada})`;
      const customers = [
        await customer(fixture, { club: clubId }),
        await customer(fixture, { user: bo }),
      ];
      const clubPlan = createId();
      await fixture.sql`insert into billing_subscriptions
        (id, organization_id, vendor_subscription_id, evidence, current, amount_minor, seat_count, observed_at, created_at)
        values (${clubPlan}, ${clubId}, ${`sub_${clubPlan}`}, ${{
          lifecycle: 'active',
          settlement: {
            kind: 'paid',
            invoiceId: 'in_overview_club',
            period: period(clubPlan, 3, beyond),
          },
        }}, true, 1000, 6, ${at(3)}, ${at(3)})`;
      // A Premium subscription whose renewal payment failed.
      const pastDue = createId();
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, amount_minor, observed_at, created_at)
        values (${pastDue}, ${bo}, ${`sub_${pastDue}`}, ${{
          lifecycle: 'past_due',
          settlement: {
            kind: 'renewal_failed',
            invoiceId: 'in_overview_failed',
            period: period(pastDue, 10, beyond),
            previous: {
              invoiceId: 'in_overview_previous',
              period: period(pastDue, 1, at(10)),
            },
          },
        }}, true, 1200, ${at(10)}, ${at(1)})`;
      // Two that no longer pay: one cancelled inside a paid period, one whose
      // paid period ran out. Each is still its owner's latest subscription.
      const [cancelledOwner, lapsedOwner] = [
        await fixture.user(),
        await fixture.user(),
      ];
      const [cancelled, lapsed] = [createId(), createId()];
      customers.push(
        await customer(fixture, { user: cancelledOwner }),
        await customer(fixture, { user: lapsedOwner }),
      );
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, amount_minor, observed_at, created_at)
        values (${cancelled}, ${cancelledOwner}, ${`sub_${cancelled}`}, ${{
          lifecycle: 'canceled',
          settlement: {
            kind: 'paid',
            invoiceId: 'in_overview_cancelled',
            period: period(cancelled, 3, beyond),
          },
        }}, true, 1200, ${at(3)}, ${at(3)}),
        (${lapsed}, ${lapsedOwner}, ${`sub_${lapsed}`}, ${{
          lifecycle: 'active',
          settlement: {
            kind: 'paid',
            invoiceId: 'in_overview_lapsed',
            period: period(lapsed, 1, at(20)),
          },
        }}, true, 1200, ${at(1)}, ${at(1)})`;
      // A second Club plan the club opened and never paid for.
      const unpaidClub = createId();
      await fixture.sql`insert into billing_subscriptions
        (id, organization_id, vendor_subscription_id, evidence, current, amount_minor, seat_count, observed_at, created_at)
        values (${unpaidClub}, ${clubId}, ${`sub_${unpaidClub}`}, ${{
          lifecycle: 'incomplete',
          settlement: { kind: 'unpaid' },
        }}, false, 1000, 4, ${at(5)}, ${at(5)})`;
      // A renewal Stripe has not collected yet: still paying (LAUNCH-4.11).
      const dueOwner = await fixture.user();
      customers.push(await customer(fixture, { user: dueOwner }));
      const due = createId();
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, amount_minor, observed_at, created_at)
        values (${due}, ${dueOwner}, ${`sub_${due}`}, ${{
          lifecycle: 'active',
          settlement: {
            kind: 'renewal_due',
            invoiceId: 'in_overview_due',
            period: period(due, 20, beyond),
            previous: {
              invoiceId: 'in_overview_due_previous',
              period: period(due, 1, at(20)),
            },
          },
        }}, true, 1000, ${at(20)}, ${at(1)})`;
      const paidCheckout = createId();
      await fixture.sql`insert into billing_purchases
        (id, user_id, mode, price_id, vendor_customer_id, return_origin, admitted_at, state)
        values (${paidCheckout}, ${ada}, 'test', 'price_overview', 'cus_overview', 'https://daisy.example', ${at(4)}, ${{
          kind: 'complete',
          startedAt: at(4),
          sessionId: 'cs_test_overview',
          customerId: 'cus_overview',
          subscriptionId: `sub_${clubPlan}`,
        }})`;

      // A challenge is always in the standard format.
      const formatId = 'freestyle';
      const roomId = await fixture.room(adaActor, formatId, {
        created_at: at(6),
      });
      const [room] =
        (await fixture.sql`select lobby_id from rooms where id = ${roomId}`) as {
          lobby_id: string;
        }[];
      for (const accepted of [true, false])
        await fixture.insert('challenges', {
          id: createId(),
          challenger_actor_id: adaActor,
          challenged_actor_id: boActor,
          mode: 'casual',
          format_id: formatId,
          lobby_id: room!.lobby_id,
          room_id: accepted ? roomId : null,
          follow_until: accepted ? at(7) : null,
          created_at: at(6),
          expires_at: at(7),
        });
      await fixture.sql`insert into contact_pairs (low_actor_id, high_actor_id) values (${low}, ${high}) on conflict do nothing`;
      await fixture.sql`insert into friendships (low_actor_id, high_actor_id, requester_actor_id, state, requested_at, accepted_at)
        values (${low}, ${high}, ${adaActor}, 'accepted', ${at(7)}, ${at(8)})`;
      const requestId = createId();
      await fixture.sql`insert into league_requests
        (id, form_id, fields_digest, league_name, schools, seasons, style, divisions, needs,
         contact_name, contact_role, contact_email, next_attempt_at, created_at)
        values (${requestId}, ${requestId}, ${'b'.repeat(64)}, 'Lakes League', '10-25', '2', 'freestyle', 'open',
          'A season of Lincoln-Douglas.', 'Sam Lee', 'Director', 'sam@example.test', ${at(9)}, ${at(9)})`;

      const rankedRound = await fixture.roundWithCast(
        {
          status: 'completed',
          started_at: at(12, 10),
          completed_at: at(12, 11),
        },
        [
          { seat: 'speaker', actorId: adaActor },
          { seat: 'speaker', slot: 1, actorId: boActor },
        ],
      );
      await fixture.pinRanked(rankedRound.id);
      // A judge takes a slot the Round froze for one.
      const cy = await fixture.user();
      const cyActor = await fixture.actor(cy);
      const judged = resolveRoomConfiguration(
        oneOnOneDefinition,
        oneOnOneSettings,
      );
      if (!judged.ok) throw new Error('The judged format did not compile');
      await fixture.roundWithCast(
        {
          format_id: 'one-on-one',
          format_version: 2,
          rules_snapshot: judged.rules,
          // Abandoned after its start: a judged Round completes only on a ruling.
          status: 'abandoned',
          started_at: at(13, 10),
          completed_at: at(13, 11),
        },
        [
          { seat: 'affirmative', actorId: adaActor },
          { seat: 'negative', actorId: boActor },
          { seat: 'judge', actorId: cyActor },
        ],
        { rules: judged.rules },
      );
      // A member-owned tournament that bought an event upgrade.
      const lobbyId = createId();
      await fixture.sql`insert into lobbies (id, kind, owner_user_id, name, handle, age_rule)
        values (${lobbyId}, 'tournament', ${ada}, 'Overview Open', ${`t-${lobbyId}`}, 'adults')`;
      await fixture.sql`insert into tournaments (lobby_id) values (${lobbyId})`;
      const hostingId = createId();
      await fixture.sql`insert into tournament_hosting_purchases
        (id, lobby_id, payer_user_id, tier, amount, mode, state, vendor_session_id, vendor_payment_intent_id, created_at, paid_at)
        values (${hostingId}, ${lobbyId}, ${ada}, 'event_64', 4900, 'test', 'paid', ${`cs_test_${hostingId}`}, ${`pi_${hostingId}`}, ${at(14)}, ${at(14)})`;
      // Ada's invitations: two accepted (Cy, who went on to judge, and Dee,
      // who has not played), one link still open, and one from January.
      const dee = await fixture.user();
      const invitation = (
        state: 'pending' | 'accepted' | 'withdrawn',
        createdAt: string,
        accepted: string | null,
      ) => ({
        id: createId(),
        inviter_user_id: ada,
        channel: state === 'pending' ? 'link' : 'email',
        email: state === 'withdrawn' ? 'friend@example.test' : null,
        link_digest: state === 'pending' ? createId() : null,
        state,
        accepted_user_id: accepted,
        expires_at: addMs(createdAt, 14 * 86_400_000),
        ended_at: state === 'pending' ? null : createdAt,
        created_at: createdAt,
      });
      for (const row of [
        invitation('accepted', at(2), cy),
        invitation('accepted', at(2, 13), dee),
        invitation('pending', at(5), null),
        invitation('withdrawn', '2005-01-20T12:00:00.000Z', null),
      ])
        await fixture.insert('member_invitations', row);
      const after = await readAt().finally(async () => {
        await fixture.sql`delete from tournament_hosting_purchases where id = ${hostingId}`;
        await fixture.sql`delete from tournaments where lobby_id = ${lobbyId}`;
        await fixture.sql`delete from lobbies where id = ${lobbyId}`;
        await fixture.sql`delete from league_requests where id = ${requestId}`;
        await fixture.sql`delete from friendships where low_actor_id = ${low} and high_actor_id = ${high}`;
        await fixture.sql`delete from contact_pairs where low_actor_id = ${low} and high_actor_id = ${high}`;
        await fixture.sql`delete from billing_purchases where id = ${paidCheckout}`;
        await fixture.sql`delete from billing_subscriptions where id in (${clubPlan}, ${pastDue}, ${cancelled}, ${lapsed}, ${due}, ${unpaidClub})`;
        await fixture.sql`delete from billing_customers where id in ${fixture.sql(customers)}`;
        await fixture.sql`delete from organizations where id = ${clubId}`;
      });
      assert({
        given:
          'a paid Club plan of six $10 seats, a Premium renewal not yet collected, a failed one, and a cancelled and a lapsed Premium',
        should:
          'add the Club by its seats and the due renewal to recurring revenue, and the failure as past due',
        actual: [
          after.revenue.mrrMinor - before.revenue.mrrMinor,
          after.revenue.club.active - before.revenue.club.active,
          after.revenue.club.seats - before.revenue.club.seats,
          after.revenue.premium.active - before.revenue.premium.active,
          after.revenue.premium.pastDue - before.revenue.premium.pastDue,
        ],
        expected: [7000, 1, 6, 1, 1],
      });
      assert({
        given:
          'three invitations sent in the window, two accepted, one of those people seated, and one sent before',
        should:
          'count what was sent, accepted and reached a first Round in each window',
        actual: after.invitations,
        expected: {
          sent: { current: 3, previous: 1 },
          accepted: { current: 2, previous: 0 },
          reachedFirstRound: { current: 1, previous: 0 },
        },
      });
      assert({
        given:
          'four Premium subscriptions and a Club plan bought and paid in the window, and a Club plan never paid',
        should: 'count the paid ones, Premium apart from the Club',
        actual: [after.revenue.premiumStarted, after.revenue.clubStarted],
        expected: [
          { current: 4, previous: 0 },
          { current: 1, previous: 0 },
        ],
      });
      assert({
        given: 'two debaters and a judge in their first Rounds',
        should: 'count each member once',
        actual: after.people.firstRound,
        expected: { current: 3, previous: 0 },
      });
      assert({
        given: 'one completed ranked Round and no casual one',
        should: 'count it under ranked alone',
        actual: [after.rounds.ranked, after.rounds.casual],
        expected: [
          { current: 1, previous: 0 },
          { current: 0, previous: 0 },
        ],
      });
      assert({
        given: 'a member judging a Round two others debated',
        should: 'count the judge apart from the debaters',
        actual: [after.people.judges, after.people.debaters],
        expected: [
          { current: 1, previous: 0 },
          { current: 2, previous: 0 },
        ],
      });
      assert({
        given: 'one tournament that paid $49 for an event upgrade',
        should: 'count the sale and sum its amount',
        actual: [after.revenue.hostingPaid, after.revenue.hostingPaidMinor],
        expected: [
          { current: 1, previous: 0 },
          { current: 4900, previous: 0 },
        ],
      });
      assert({
        given: 'one checkout that was paid',
        should: 'count it as opened and as completed',
        actual: [
          after.revenue.checkoutsStarted,
          after.revenue.checkoutsCompleted,
        ],
        expected: [
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
        ],
      });
      assert({
        given:
          'two challenges of which one became a Room, a friendship and a League request',
        should: 'count the accepted challenge, the friendship and the request',
        actual: [
          after.features.challengesAccepted,
          after.features.friendships,
          after.demand.leagueRequests,
        ],
        expected: [
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
        ],
      });
    });
  });

  test('counts a judge who leaves and returns in one Round once', async () => {
    const readAt = () =>
      withDatabase(url, (database) =>
        database.readBusinessOverview({
          now: '2006-03-01T00:00:00.000Z',
          days: 28,
          billingMode: 'test',
        }),
      );
    await withFixture(url, async (fixture) => {
      const judge = await account(fixture, '2006-02-05T09:00:00.000Z');
      const judgeActor = await fixture.actor(judge);
      const judged = resolveRoomConfiguration(
        oneOnOneDefinition,
        oneOnOneSettings,
      );
      if (!judged.ok) throw new Error('The judged format did not compile');
      // Assigned, replaced and assigned again: two judge rows, one Round.
      await fixture.roundWithCast(
        {
          format_id: 'one-on-one',
          format_version: 2,
          rules_snapshot: judged.rules,
          status: 'completed',
          winning_side: 'affirmative',
          started_at: '2006-02-10T10:00:00.000Z',
          completed_at: '2006-02-10T10:45:00.000Z',
        },
        [
          { seat: 'affirmative' },
          { seat: 'negative' },
          { seat: 'judge', actorId: judgeActor },
          { seat: 'judge', actorId: judgeActor },
        ],
        { rules: judged.rules },
      );
      const after = await readAt();
      assert({
        given: 'a new member who holds two judge rows in one completed Round',
        should: 'count one Round taken and completed, and no second Round',
        actual: [
          after.activation.signedUp,
          after.activation.seated,
          after.activation.completedRound,
          after.activation.completedSecondRound,
        ],
        expected: [1, 1, 1, 0],
      });
    });
  });

  test('counts a refund the vendor confirmed', async () => {
    // A refund exists only behind account closure, and its evidence is
    // stamped by the database clock, so this window ends just after now.
    const readNow = async (sql: SQL) => {
      const [clock] = await sql`select clock_timestamp() as now`;
      return withDatabase(url, (database) =>
        database.readBusinessOverview({
          now: addMs((clock!.now as Date).toISOString(), 60_000),
          days: 7,
          billingMode: 'test',
        }),
      );
    };
    await withBillingRefunds(async ({ fixture, userId, actorId }) => {
      const before = await readNow(fixture.sql);
      const refundId = createId();
      await fixture.sql.begin(async (tx) => {
        await tx`set local role daisy_web`;
        await tx`select * from public.daisy_authorization_accounts_v2(array[${actorId}]::text[],null::text,true)`;
        const [job] =
          await tx`select id from privacy_jobs where subject_ref=${userId} and vendor='stripe'`;
        await settleCandidateRefund(tx, job!.id, refundId);
      });
      const after = await readNow(fixture.sql);
      assert({
        given: 'one $10 refund the vendor reported as succeeded',
        should: 'count it and sum its amount in the window',
        actual: [
          after.revenue.refunds.current - before.revenue.refunds.current,
          after.revenue.refundedMinor.current -
            before.revenue.refundedMinor.current,
        ],
        expected: [1, 1000],
      });
    });
  });
});
