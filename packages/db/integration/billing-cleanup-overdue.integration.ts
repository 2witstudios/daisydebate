import { createAvailabilityStore } from '../src/stores/availability';
import { createBillingStore } from '../src/stores/billing';
import { openDatabaseResources } from '../src/resources';
import { hostWaits } from '@daisy/worker/host';
import { SQL } from 'bun';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { requireTestServices } from '@daisy/config';
import { createId } from '@paralleldrive/cuid2';
import { withFixture } from './constraint-helpers';

const { databaseUrl } = requireTestServices(process.env);
setupRitewayBun();

const HOUR_MS = 3_600_000;

test('the oldest closure cleanup owed past its bound, by account, and how many are (LAUNCH-15.3)', async () =>
  withFixture(databaseUrl, async (fixture) => {
    const pool = new SQL(databaseUrl, { max: 4 }),
      instanceId = createId();
    const reserve = pool.reserve.bind(pool);
    pool.reserve = async (options) => {
      const connection = await reserve(options);
      await connection`set role daisy_web`;
      return connection;
    };
    const resources = openDatabaseResources({
      waits: hostWaits,
      url: databaseUrl,
      client: pool,
    });
    const database = {
      ...createAvailabilityStore(resources),
      ...createBillingStore(resources, { nextId: createId }),
    };
    const store = database.billingCleanup(instanceId);
    // Older than any cleanup another suite leaves, so these are the oldest.
    const jobs = [
      {
        id: createId(),
        userId: await fixture.user(),
        at: '2001-01-01T00:00:00.000Z',
      },
      {
        id: createId(),
        userId: await fixture.user(),
        at: '2001-01-02T00:00:00.000Z',
      },
      { id: createId(), userId: await fixture.user(), at: null },
    ];
    try {
      for (const job of jobs)
        await fixture.sql`insert into privacy_jobs(id,subject_ref,vendor,created_at,retry_at)
          values(${job.id},${job.userId},'stripe',coalesce(${job.at}::timestamptz,clock_timestamp()),clock_timestamp())`;
      await database.renewServiceInstance({ instanceId, role: 'web' });
      const both = await store.overdueCleanups(2 * HOUR_MS);
      await fixture.sql`delete from privacy_jobs where id=${jobs[0]!.id}`;
      await database.renewServiceInstance({ instanceId, role: 'web' });
      const one = await store.overdueCleanups(2 * HOUR_MS);
      const [owed] =
        await fixture.sql`select count(*)::int as n from privacy_jobs where vendor='stripe' and status='pending' and created_at <= clock_timestamp() - interval '2 hours'`;
      assert({
        given:
          'two Stripe cleanups owed for decades and one just begun, then the oldest finished',
        should:
          'name the oldest owed account, never one inside the bound, and count every overdue one',
        actual: [
          both.oldest?.userId,
          both.oldest?.state,
          both.oldest?.beganAt,
          one.oldest?.userId,
          one.overdue === owed!.n,
          [both, one].some((read) => read.oldest?.userId === jobs[2]!.userId),
        ],
        expected: [
          jobs[0]!.userId,
          null,
          '2001-01-01T00:00:00.000Z',
          jobs[1]!.userId,
          true,
          false,
        ],
      });
    } finally {
      for (const job of jobs)
        await fixture.sql`delete from privacy_jobs where id=${job.id}`;
      await fixture.sql`delete from service_instances where instance_id=${instanceId}`;
      await pool.close({ timeout: 0 });
    }
  }));
