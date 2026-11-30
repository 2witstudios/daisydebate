import { assert, setupRitewayBun, test } from 'riteway/bun';
import { readRealtimeTransportConfig } from './realtime-transport';
setupRitewayBun();
test('realtime origins are exact and absent configuration denies upgrades', () => {
  assert({
    given: 'empty or explicit origin configuration',
    should: 'keep fail-closed exact origins',
    actual: [
      readRealtimeTransportConfig({}).allowedOrigins,
      readRealtimeTransportConfig({
        REALTIME_ALLOWED_ORIGINS: 'https://daisy.example',
      }).allowedOrigins,
    ],
    expected: [[], ['https://daisy.example']],
  });
});
test('production transport caps hold when no override is configured', () => {
  const config = readRealtimeTransportConfig({});
  assert({
    given: 'no transport tuning in the environment',
    should:
      'keep the production per-address, per-member and unauthenticated caps',
    actual: [
      config.maxPerIp,
      config.maxUpgradesPerWindow,
      config.upgradeWindowMs,
      config.maxPerActor,
      config.maxUnauthenticated,
    ],
    expected: [20, 60, 60_000, 8, 4],
  });
});

test('a refused PUBLIC_APP_URL fallback names PUBLIC_APP_URL (ISSUE-620)', () => {
  const refusal = (env: Record<string, string>) => {
    try {
      readRealtimeTransportConfig(env);
      return 'accepted';
    } catch (error) {
      return (error as Error).message;
    }
  };
  assert({
    given:
      'an unset REALTIME_ALLOWED_ORIGINS falling back to a PUBLIC_APP_URL that is not a bare origin, then the same value set directly',
    should: 'name the key the operator actually set',
    actual: [
      refusal({ PUBLIC_APP_URL: 'https://daisy.example/' }),
      refusal({ REALTIME_ALLOWED_ORIGINS: 'https://daisy.example/' }),
    ],
    expected: [
      'Invalid realtime transport configuration: PUBLIC_APP_URL',
      'Invalid realtime transport configuration: REALTIME_ALLOWED_ORIGINS.0',
    ],
  });
});
