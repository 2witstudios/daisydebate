import { hostWaits } from '@daisy/worker/host';
import { afterAll } from 'bun:test';
import { systemClock, systemId, type Clock } from '@daisy/clock';
import { createApp } from '../src/server/app';
import { testDatabaseUrl, testRedisUrl, type TestApp } from './fixtures';
import { betaMessagingPolicy } from '../src/features/messaging/beta-policy';
import { composer } from '../src/server/composition.test-support';
import { createFaultProxy, throughProxy } from './fault-proxy';

/**
 * A second app over `testApp`'s environment and mailbox with one real
 * service (PostgreSQL or Redis) behind a pausable fault proxy this suite
 * owns, for outage proofs; the shared stack itself is never stopped (ADR
 * 0034). Its log output is discarded, and both close after the suite. Pass
 * a clock to step time through an outage.
 */
export function createFaultedApp(
  testApp: TestApp,
  service: 'DATABASE_URL' | 'REDIS_URL',
  clock: Clock = systemClock,
) {
  const url = (
    service === 'DATABASE_URL' ? testDatabaseUrl : testRedisUrl
  ) as string;
  const target = new URL(url);
  const proxy = createFaultProxy({
    hostname: target.hostname,
    port: Number(target.port),
  });
  const app = createApp({
    waits: hostWaits,
    messagingPolicy: betaMessagingPolicy,
    env: { ...testApp.env, [service]: throughProxy(url, proxy) },
    fetch: testApp.mailbox.fetch,
    clock,
    ids: systemId,
    logDestination: { write: () => {} },
  });
  afterAll(async () => {
    proxy.close();
    await app.close();
  });
  return { app, proxy, routes: composer(app) };
}
