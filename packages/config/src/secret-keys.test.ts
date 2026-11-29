import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { secretConfigKeys } from './index';

setupRitewayBun();

describe('secret configuration keys', () => {
  test('lists every schema field marked secret, across every schema', () => {
    assert({
      given:
        'the server, realtime, auth, mail, media worker and migration schemas',
      should:
        'derive the secret-bearing keys from the fields themselves, each once',
      actual: [...secretConfigKeys].sort(),
      expected: [
        'ATTENDANCE_PUBLIC_PROBE',
        'BETTER_AUTH_SECRET',
        'BRAVE_SEARCH_API_KEY',
        'DATABASE_URL',
        'LIVEKIT_API_KEY',
        'LIVEKIT_API_SECRET',
        'MEDIA_WORKER_DATABASE_URL',
        'MEDIA_WORKER_SECRET',
        'MIGRATION_DATABASE_URL',
        'OPENROUTER_API_KEY',
        'OPERATOR_API_KEYS',
        'OPS_PROBE_TOKEN',
        'POSTHOG_API_KEY',
        'POSTHOG_PERSONAL_API_KEY',
        'RECIPIENT_HASH_SECRET',
        'REDIS_URL',
        'RESEND_API_KEY',
        'RESEND_WEBHOOK_SECRET',
        'STRIPE_SECRET_KEY',
        'STRIPE_WEBHOOK_SECRET',
      ],
    });
  });
});
