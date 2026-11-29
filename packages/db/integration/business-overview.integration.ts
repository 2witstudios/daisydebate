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
});
