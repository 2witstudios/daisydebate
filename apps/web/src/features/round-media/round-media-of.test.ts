import { virtualClock } from '@daisy/clock/testing';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { fixedClock, sequentialId } from '@daisy/clock';
import { createApp } from '../../server/app';
import { betaMessagingPolicy } from '../messaging/beta-policy';
import { roundMediaOf } from './composition';

setupRitewayBun();

const app = () =>
  createApp({
    waits: virtualClock(),
    messagingPolicy: betaMessagingPolicy,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://unit:unit@localhost:5432/unit',
      REDIS_URL: 'redis://localhost:6379',
      REDIS_NAMESPACE: 'unit-a',
      PUBLIC_APP_URL: 'http://localhost:3000',
      LOG_LEVEL: 'silent',
    },
    fetch: async () => Response.json({}),
    clock: fixedClock('2026-11-29T00:00:00.000Z'),
    ids: sequentialId('app'),
  });

test('one round media runtime per app, whoever asks (FAST-11)', () => {
  const one = app();
  const other = app();
  assert({
    given:
      'the routes, capture, Round commands and process work each asking for round media',
    should:
      "get the app's one runtime, so a session has one polling loop in the process",
    actual: [
      roundMediaOf(one) === roundMediaOf(one),
      roundMediaOf(one) === roundMediaOf(other),
    ],
    expected: [true, false],
  });
});
