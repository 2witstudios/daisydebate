import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createRecordingLogger } from '../../server/test-loggers.test-support';
import { virtualClock } from '@daisy/clock/testing';
import { createReadinessHandler } from './readiness';
import { noopErrorReporter } from '@daisy/observability';

setupRitewayBun();

const probe = (healthy: boolean | (() => Promise<boolean>)) => ({
  health: typeof healthy === 'function' ? healthy : async () => healthy,
});

describe('createReadinessHandler (ISSUE-146: cold-start ordering)', () => {
  test('reports ready only once every dependency answers healthy', async () => {
    const { logger } = createRecordingLogger();
    const handler = createReadinessHandler({
      database: probe(true),
      redis: probe(true),
      isDraining: () => false,
      logger,
      reporter: noopErrorReporter,
      waits: virtualClock(),
    });
    const response = await handler(new Request('http://x/api/health/ready'));
    assert({
      given: 'a healthy database and redis, not draining',
      should: 'answer 200 ready',
      actual: { status: response.status, body: await response.json() },
      expected: { status: 200, body: { status: 'ready' } },
    });
  });

  test('stays closed until start-up checks settle', async () => {
    let checked = false;
    const handler = createReadinessHandler({
      database: probe(true),
      redis: probe(true),
      isDraining: () => false,
      startupChecked: () => checked,
      logger: createRecordingLogger().logger,
      reporter: noopErrorReporter,
      waits: virtualClock(),
    });
    const before = (await handler(new Request('http://x/api/health/ready')))
      .status;
    checked = true;
    assert({
      given: 'a start-up check still running, then settled',
      should: 'refuse traffic until it settles',
      actual: [
        before,
        (await handler(new Request('http://x/api/health/ready'))).status,
      ],
      expected: [503, 200],
    });
  });

  test('reports unavailable while the database is genuinely down — no persistent boot flag, a live check every call', async () => {
    const { logger } = createRecordingLogger();
    // Simulates the cold-start window: PostgreSQL is not reachable yet.
    let databaseReady = false;
    const handler = createReadinessHandler({
      database: probe(() => Promise.resolve(databaseReady)),
      redis: probe(true),
      isDraining: () => false,
      logger,
      reporter: noopErrorReporter,
      waits: virtualClock(),
    });
    const duringColdStart = await handler(
      new Request('http://x/api/health/ready'),
    );
    databaseReady = true;
    const afterDatabaseAnswers = await handler(
      new Request('http://x/api/health/ready'),
    );
    assert({
      given:
        'the database unhealthy, then healthy, on the same handler with no restart',
      should:
        'answer 503 unavailable during the outage and 200 ready the moment it recovers, proving readiness is a live check rather than a boot-time flag',
      actual: {
        duringColdStart: {
          status: duringColdStart.status,
          body: await duringColdStart.json(),
        },
        afterDatabaseAnswers: {
          status: afterDatabaseAnswers.status,
          body: await afterDatabaseAnswers.json(),
        },
      },
      expected: {
        duringColdStart: { status: 503, body: { status: 'unavailable' } },
        afterDatabaseAnswers: { status: 200, body: { status: 'ready' } },
      },
    });
  });

  test('stays ready while Redis is down, and still asks it (LAUNCH-8.8c)', async () => {
    let asked = 0;
    const handler = createReadinessHandler({
      database: probe(true),
      // A stalled Redis: asked, and never answering.
      redis: probe(() => {
        asked += 1;
        return new Promise<boolean>(() => {});
      }),
      isDraining: () => false,
      logger: createRecordingLogger().logger,
      reporter: noopErrorReporter,
      waits: virtualClock(),
    });
    const response = await handler(new Request('http://x/api/health/ready'));
    assert({
      given: 'PostgreSQL answering and Redis stalled',
      should:
        'answer 200 ready, so Fly keeps routing members and capture to web, having asked Redis for its report',
      actual: { status: response.status, asked },
      expected: { status: 200, asked: 1 },
    });
  });

  test('reports unavailable while draining, even with healthy dependencies', async () => {
    const { logger } = createRecordingLogger();
    const handler = createReadinessHandler({
      database: probe(true),
      redis: probe(true),
      isDraining: () => true,
      logger,
      reporter: noopErrorReporter,
      waits: virtualClock(),
    });
    const response = await handler(new Request('http://x/api/health/ready'));
    assert({
      given: 'healthy dependencies but a draining process',
      should: 'answer 503 unavailable',
      actual: response.status,
      expected: 503,
    });
  });
});
