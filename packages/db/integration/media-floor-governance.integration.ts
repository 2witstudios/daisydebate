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
    assert({
      given: 'a renewal of no time at all',
      should: 'refuse it rather than lapse the floor',
      actual: refused,
      expected: 'VALIDATION',
    });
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
