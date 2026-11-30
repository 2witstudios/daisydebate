import { mediaPhase } from '@daisy/debate-engine';
import { admitsPrincipalAccess } from '@daisy/auth/authorization';
import { requireTestServices } from '@daisy/config';
import { SQL } from 'bun';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createMediaWorkerDatabase } from '../src/media-worker-database';
import { WORK_CHANNEL } from '../src/work-wake';
import { withFixture } from './constraint-helpers';
import {
  mediaTestHuman,
  mediaTestStore,
  mediaTestTick,
} from './media-session.test-support';
setupRitewayBun();
const { databaseUrl } = requireTestServices(process.env);

test("a Round's new media session wakes the capture worker once (ISSUE-1590)", async () => {
  await withFixture(databaseUrl, async (fixture) => {
    const { roundId, seat } = await mediaTestHuman(fixture);
    const store = mediaTestStore(fixture.sql);
    const listener = new SQL(databaseUrl, { max: 1 });
    const worker = createMediaWorkerDatabase({
      url: databaseUrl,
      client: listener,
    });
    let wakes = 0;
    let next = Promise.withResolvers<void>();
    const subscription = await worker.listenMediaWakes({
      onWake: () => {
        wakes++;
        next.resolve();
      },
    });
    const woken = async () => {
      await Promise.race([
        next.promise,
        Bun.sleep(10_000).then(() => {
          throw new Error('No media wake arrived');
        }),
      ]);
      next = Promise.withResolvers<void>();
    };
    const bind = () =>
      store.ensureBinding({
        mediaPhase,
        roundId,
        caller: { actorId: seat.actorId, admits: admitsPrincipalAccess },
        buildProjection: mediaTestTick,
      });
    let sessionId: string | null = null;
    try {
      // The LISTEN's own acknowledgement wakes discovery once.
      await woken();
      const listening = wakes;
      sessionId = (await bind()).sessionId;
      await woken();
      const created = wakes - listening;
      await bind();
      // A marker after the second binding: a wake it sent would arrive first.
      await fixture.sql`select pg_notify(${WORK_CHANNEL}, 'media')`;
      await woken();
      assert({
        given:
          'a first binding that creates the session, a second that finds it, then a marker',
        should: 'wake the capture worker for the new session only',
        actual: { created, afterRebindAndMarker: wakes - listening - created },
        expected: { created: 1, afterRebindAndMarker: 1 },
      });
    } finally {
      await subscription.unlisten();
      await listener.close();
      if (sessionId)
        await fixture.sql.unsafe('delete from media_sessions where id=$1', [
          sessionId,
        ]);
    }
  });
});
