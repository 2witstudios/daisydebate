import { createId } from '@paralleldrive/cuid2';
import { requireTestServices } from '@daisy/config';
import { drizzle } from 'drizzle-orm/bun-sql';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { owePremiumTrialUsed } from '../src/premium-trial-used';
import { releaseRoundDecision } from '../src/round-decision-release';
import { createAuthorizationSubject } from './authorization.test-support';
import { withFixture, type Fixture } from './constraint-helpers';

setupRitewayBun();
const { databaseUrl } = requireTestServices(process.env);

const AT = '2026-11-30T12:00:00.000Z';

/** A member born in `birthMonth`, with a verified address. */
const memberBorn = async (f: Fixture, birthMonth: string) => {
  const member = await createAuthorizationSubject(f);
  await f.sql`insert into account_age(user_id,birth_month,version,recorded_at)
    values(${member.userId},${birthMonth},1,now())
    on conflict (user_id) do update set birth_month=excluded.birth_month,
      version=account_age.version+1`;
  return member;
};

/** A casual Round hosted by `host`, whose `kind` use was held from `source`. */
const roundSpending = async (
  f: Fixture,
  host: string,
  kind: 'casual_ai_judge' | 'round_analysis',
  source: Record<string, string>,
) => {
  const roundId = await f.round({ created_by_actor_id: host });
  await f.insert('usage_reservations', {
    id: createId(),
    actor_id: host,
    round_id: roundId,
    kind,
    reserved_at: new Date(AT),
    source,
    state: { kind: 'reserved' },
  });
  return roundId;
};

const trialRows = async (f: Fixture, roundId: string) =>
  (
    (await f.sql`select user_id from notifications
      where round_id=${roundId} and kind='premium_trial_used'`) as {
      user_id: string;
    }[]
  ).map((row) => row.user_id);

const beta = {
  kind: 'beta',
  startsAt: '2026-11-01T00:00:00.000Z',
  endsAt: '2026-12-01T00:00:00.000Z',
};

test('a released decision owes the host the trial-used notice only when their free AI judge decided it (ADR 0941 §8)', async () => {
  await withFixture(databaseUrl, async (f) => {
    const adult = await memberBorn(f, '1990-01');
    const minor = await memberBorn(f, `${new Date().getUTCFullYear() - 15}-01`);
    const free = await roundSpending(f, adult.actorId, 'casual_ai_judge', {
      kind: 'lifetime',
    });
    const paid = await roundSpending(f, adult.actorId, 'casual_ai_judge', beta);
    const young = await roundSpending(f, minor.actorId, 'casual_ai_judge', {
      kind: 'lifetime',
    });
    const database = drizzle({ client: f.sql });
    for (const roundId of [free, paid, young])
      await database.transaction((tx) =>
        releaseRoundDecision(tx, { roundId, at: AT, recipients: [] }),
      );
    // Released twice: still one notice.
    await database.transaction((tx) =>
      releaseRoundDecision(tx, { roundId: free, at: AT, recipients: [] }),
    );
    assert({
      given:
        'decisions released for an adult host’s free AI judge, a beta-paid one, and a 15-year-old host’s free one',
      should:
        'owe the adult one notice for the free trial and nothing for the paid judge or the minor (LAUNCH-11 youth rule)',
      actual: {
        free: await trialRows(f, free),
        paid: await trialRows(f, paid),
        young: await trialRows(f, young),
      },
      expected: { free: [adult.userId], paid: [], young: [] },
    });
  });
});

test('a delivered free analysis owes its reader the trial-used notice, a paid one nothing', async () => {
  await withFixture(databaseUrl, async (f) => {
    const reader = await memberBorn(f, '1985-06');
    const free = await roundSpending(f, reader.actorId, 'round_analysis', {
      kind: 'lifetime',
    });
    const paid = await roundSpending(f, reader.actorId, 'round_analysis', beta);
    const database = drizzle({ client: f.sql });
    for (const roundId of [free, paid])
      await database.transaction((tx) =>
        owePremiumTrialUsed(tx, {
          trial: 'round_analysis',
          roundId,
          actorId: reader.actorId,
          at: AT,
        }),
      );
    const [email] = (await f.sql`select e.state,
        to_char(e.next_attempt_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as due
      from notification_emails e join notifications n on n.id=e.notification_id
      where n.round_id=${free} and n.kind='premium_trial_used'`) as {
      state: string;
      due: string;
    }[];
    assert({
      given:
        'an adult’s free Round analysis delivered, then one paid by their beta month',
      should:
        'owe one notice for the free one, emailed the next day, and nothing for the paid one',
      actual: {
        free: await trialRows(f, free),
        paid: await trialRows(f, paid),
        email,
      },
      expected: {
        free: [reader.userId],
        paid: [],
        email: { state: 'queued', due: '2026-12-01T12:00:00.000Z' },
      },
    });
  });
});
