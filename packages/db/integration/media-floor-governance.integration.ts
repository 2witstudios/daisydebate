import { requireTestServices } from '@daisy/config';
import { createId } from '@paralleldrive/cuid2';
import { drizzle } from 'drizzle-orm/bun-sql';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { floorGovernanceOperations } from '../src/media-floor-governance';
import { withFixture } from './constraint-helpers';

setupRitewayBun();
const { databaseUrl: url } = requireTestServices(process.env);

test('web renews floor governance by the database clock and never moves it back (LAUNCH-7.1)', async () => {
  await withFixture(url, async (fixture) => {
    const governance = floorGovernanceOperations({
      database: drizzle({ client: fixture.sql }),
    });
    const [clock] = await fixture.sql<
      { now: Date }[]
    >`select clock_timestamp() as now`;
    const now = clock!.now;
    const long = await governance.renewFloorGovernance(60_000);
    const short = await governance.renewFloorGovernance(1);
    assert({
      given: 'a renewal a minute out, then one a millisecond out',
      should:
        'govern a minute past the database clock, and keep the later instant',
      actual: [
        long.governedUntilMs >= now.getTime() + 60_000,
        short.governedUntilMs,
      ],
      expected: [true, long.governedUntilMs],
    });
    const refused = await governance.renewFloorGovernance(0).then(
      () => 'accepted',
      (error: { code?: string }) => error.code,
    );
    // No later suite's Round may meet this governance lapsing (LAUNCH-8.1).
    await fixture.sql`update media_floor_governance set governed_until=to_timestamp(0), lapsed_from=null, lapsed_to=null`;
    assert({
      given: 'a renewal of no time at all',
      should: 'refuse it rather than lapse the floor',
      actual: refused,
      expected: 'VALIDATION',
    });
  });
});

test('a renewal that finds governance run out records the lapse it ends (LAUNCH-8.1)', async () => {
  await withFixture(url, async (fixture) => {
    const governance = floorGovernanceOperations({
      database: drizzle({ client: fixture.sql }),
    });
    const span = async () =>
      (
        (await fixture.sql`select lapsed_from, lapsed_to, governed_until from media_floor_governance`) as {
          lapsed_from: Date | null;
          lapsed_to: Date | null;
          governed_until: Date;
        }[]
      )[0]!;
    try {
      await fixture.sql`update media_floor_governance set governed_until=clock_timestamp()-interval '30 seconds', lapsed_from=null, lapsed_to=null`;
      const ranOut = (await span()).governed_until;
      await governance.renewFloorGovernance(5_000);
      const recorded = await span();
      await governance.renewFloorGovernance(5_000);
      const kept = await span();
      assert({
        given: 'governance run out 30 s ago, then two renewals',
        should:
          'record the lapse from the instant it ran out to the first renewal, and keep it through the next',
        actual: {
          from: recorded.lapsed_from?.getTime(),
          endsAtRenewal:
            recorded.lapsed_to !== null &&
            recorded.governed_until.getTime() - recorded.lapsed_to.getTime() ===
              5_000,
          kept: [kept.lapsed_from?.getTime(), kept.lapsed_to?.getTime()],
        },
        expected: {
          from: ranOut.getTime(),
          endsAtRenewal: true,
          kept: [
            recorded.lapsed_from?.getTime(),
            recorded.lapsed_to?.getTime(),
          ],
        },
      });
    } finally {
      await fixture.sql`update media_floor_governance set governed_until=to_timestamp(0), lapsed_from=null, lapsed_to=null`;
    }
  });
});

test('the guard’s room read names a live session’s current room and says when it ended (LAUNCH-7.2)', async () => {
  await withFixture(url, async (fixture) => {
    const governance = floorGovernanceOperations({
      database: drizzle({ client: fixture.sql }),
    });
    const roundId = await fixture.round();
    const sessionId = createId();
    const roomName = createId();
    await fixture.insert('media_sessions', {
      id: sessionId,
      round_id: roundId,
      room_name: roomName,
    });
    const live = await governance.readGuardedRoom({ roundId, sessionId });
    await fixture.sql.unsafe(
      'update media_sessions set ended_at=clock_timestamp() where id=$1',
      [sessionId],
    );
    assert({
      given: 'a live session, the same session ended, and another Round',
      should: 'name its room, then say it ended, and find nothing elsewhere',
      actual: [
        live,
        await governance.readGuardedRoom({ roundId, sessionId }),
        await governance.readGuardedRoom({
          roundId: await fixture.round(),
          sessionId,
        }),
      ],
      expected: [{ roomName, ended: false }, { roomName, ended: true }, null],
    });
  });
});
