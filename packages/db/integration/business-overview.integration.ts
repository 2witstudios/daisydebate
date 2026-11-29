import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { requireTestServices } from '@daisy/config';
import { createId } from '@paralleldrive/cuid2';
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
    database.readBusinessOverview({ now, days: 28 }),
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
      void cy;
      await fixture.sql`insert into account_beta_access (user_id, state, requested_at, decided_at, provenance)
        values (${ada}, 'approved', '2003-02-10T08:00:00Z', '2003-02-10T18:00:00Z', 'signup'),
          (${bo}, 'pending', '2003-02-10T09:00:00Z', null, 'signup')`;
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
          claimedUsername: 2,
          approved: 1,
          onboarded: 1,
          seated: 1,
          completedRound: 1,
          completedSecondRound: 0,
        },
      });
      assert({
        given:
          'one request approved ten hours after it was made, and one waiting',
        should: 'report the approval, the median wait and one more pending',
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
          'count distinct debaters in each window and the one who returned',
        actual: after.people,
        expected: {
          debaters: { current: 2, previous: 1 },
          judges: { current: 0, previous: 0 },
          spectators: { current: 0, previous: 0 },
          returning: { previousDebaters: 1, returned: 1 },
        },
      });
      assert({
        given: 'a 40 minute completed Round and an abandoned one in the window',
        should:
          'count each ending, the median length and the unnamed custom format',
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
          abandoned: { current: 1, previous: 0 },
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
          roundsAbandoned: 1,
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
    const at = (day: number, hour = 12) =>
      `2004-02-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
    const readAt = () =>
      withDatabase(url, (database) =>
        database.readBusinessOverview({
          now: '2004-03-01T00:00:00.000Z',
          days: 28,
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
      await fixture.room(adaActor, formatId, {
        created_at: at(5),
        status: 'closed',
      });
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

      const subscriptionId = createId();
      const evidence = {
        lifecycle: 'active',
        settlement: {
          kind: 'paid',
          invoiceId: 'in_business_overview',
          period: { subscriptionId, startsAt: at(3), endsAt: at(28) },
        },
      };
      await fixture.sql`insert into billing_subscriptions
        (id, user_id, vendor_subscription_id, evidence, current, renewal_off, amount_minor, observed_at, created_at)
        values (${subscriptionId}, ${ada}, ${`sub_${subscriptionId}`}, ${evidence}, true, true, 1200, ${at(3)}, ${at(3)})`;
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

      const after = await readAt();
      // Rows written past the fixture go before its purge: several restrict
      // the Rounds and accounts it deletes.
      await fixture.sql`delete from recordings where round_id = ${played.id}`;
      await fixture.sql`delete from reports where reporter_actor_id in (${adaActor}, ${boActor})`;
      await fixture.sql`delete from billing_purchases where user_id in (${ada}, ${bo})`;
      await fixture.sql`delete from billing_subscriptions where id = ${subscriptionId}`;
      await fixture.sql`delete from support_messages where id = ${messageId}`;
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
          'a Round with a bot seated, and one the platform ended after an incident',
        should: 'count each of them once',
        actual: [
          after.rounds.withBot,
          after.rounds.platformEnded,
          after.rounds.incidents,
          after.rounds.abandoned,
        ],
        expected: [
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
        ],
      });
      assert({
        given: 'two new Rooms, one closed and neither with a Round',
        should: 'count both created, none started and one closed unstarted',
        actual: after.rounds.rooms,
        expected: {
          created: { current: 2, previous: 0 },
          started: 0,
          closedUnstarted: 1,
        },
      });
      assert({
        given:
          'one paid Premium subscription with renewal off, and two open checkouts',
        should:
          'add its price and its standing, and count the checkouts as not completed',
        actual: [
          after.revenue.mrrMinor - before.revenue.mrrMinor,
          after.revenue.premium.active - before.revenue.premium.active,
          after.revenue.premium.renewalOff - before.revenue.premium.renewalOff,
          after.revenue.newSubscriptions,
          after.revenue.checkoutsStarted,
          after.revenue.checkoutsCompleted,
        ],
        expected: [
          1200,
          1,
          1,
          { current: 1, previous: 0 },
          { current: 2, previous: 0 },
          { current: 0, previous: 0 },
        ],
      });
      assert({
        given:
          'one bot practice Round, a ready recording, a follow and a reaction',
        should: 'count each feature once and the unused ones as zero',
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
              reservations: { current: 0, previous: 0 },
            },
          ],
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
          { current: 1, previous: 0 },
        ],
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
});
