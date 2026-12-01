import { hostWaits } from '@daisy/worker/host';
import { withAnalysisFixture } from './analysis-fixture-fetch';
import { withAssistantFixture } from './assistant-fixture-fetch';
import { withAnalyticsFixture } from './analytics-fixture-fetch';
import { messagingBrowserFiles } from './messaging-files-runtime';
import { messagingBrowserPolicy } from './messaging-policy';
import { launchProofPolicy } from './room-launch-policy';
import { nowMs, systemClock, systemId } from '@daisy/clock';
import { createApp } from '../../src/server/app';
import { nextWorkerToken } from '../../src/server/worker-token';
import { adoptProcessApp } from '../../src/server/process-app';
import { createMailCapture } from './mail-capture';
import { withOpenRouterStub } from '@daisy/ai-voice/testing';
import { startAudienceStateStandIn } from './audience-state-standin';
import {
  publishedStates,
  startBroadcastFeedServer,
} from './broadcast-feed-server';
import { createSelfSignedTlsEdge } from './tls-edge';
import { createMessagingRecoveryControl } from './messaging-recovery-control';
import { startStripeWorldControl } from './stripe-world-control';

/**
 * The browser suite's production server, with exactly three additions around it
 * and nothing inside it:
 *   1. the outbound mail transport is captured (the real Resend sender runs
 *      unchanged; only its HTTP call is answered locally), readable at
 *      `GET /mails?to=<address>` on the loopback capture port;
 *   2. a loopback TLS edge, because production configuration requires an
 *      HTTPS origin and a real browser needs it for Secure cookies;
 *   3. OpenRouter (AI debates) answered by a local stub, unless a real key
 *      was given for a live check by hand;
 *   4. the explicit Room test policy used by the isolated browser server.
 *      Ordinary process composition has no Room policy and stays fail-closed;
 *   5. in the billing browser run only, Stripe answered by a Stripe test
 *      world (stripe-world-control.ts).
 * Test-only: nothing under src/ imports it.
 */
const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const appPort = Number(env('PORT'));
const edgePort = Number(env('E2E_EDGE_PORT'));
const mailPort = Number(env('E2E_MAIL_PORT'));

const mailCapture = createMailCapture({
  port: mailPort,
  redisUrl: env('REDIS_URL'),
  redisNamespace: env('REDIS_NAMESPACE'),
});

// The production server below runs this app: the real environment, with
// only its mail transport captured. Nothing process-wide is replaced.
const files = await messagingBrowserFiles(process.env);
const app = createApp({
  waits: hostWaits,
  env: process.env,
  ...(process.env.E2E_STAGING_GROUPS === '1'
    ? {}
    : { messagingPolicy: messagingBrowserPolicy }),
  ...(files.runtime === null ? {} : { messagingFiles: files.runtime }),
  roomPolicy: launchProofPolicy,
  // Bot-cast journeys reach the admission and eligibility gates; this
  // server runs no AI worker, so it states the seats rather than deriving them.
  aiSeats: { debater: true, judge: true },
  // OpenRouter (AI debates) is answered locally; everything else goes
  // through the mail capture.
  fetch: withAssistantFixture(
    process.env.OPENROUTER_API_KEY,
    withAnalysisFixture(
      process.env.OPENROUTER_API_KEY,
      withOpenRouterStub(
        process.env.OPENROUTER_API_KEY,
        withAnalyticsFixture(mailCapture.captureFetch),
      ),
    ),
  ),
  clock: systemClock,
  ids: systemId,
  nextWorkerToken,
});
// The billing browser run (playwright.billing.config.ts) configures Stripe
// with fixture values; its vendor transport is then a Stripe test world,
// driven through a loopback control port. Every other run leaves billing
// unconfigured and the vendor transport untouched.
const stripeWorld =
  process.env.E2E_STRIPE_PORT === undefined
    ? null
    : startStripeWorldControl({
        port: Number(env('E2E_STRIPE_PORT')),
        appPort,
      });
adoptProcessApp(app, stripeWorld?.fetch);
if (process.env.E2E_MESSAGING_RECOVERY === '1')
  await createMessagingRecoveryControl(app, appPort);

createSelfSignedTlsEdge({ appPort, edgePort });
startBroadcastFeedServer(Number(env('E2E_FEED_PORT')));
if (process.env.BROADCAST_PUBLIC_ORIGIN)
  startAudienceStateStandIn({
    url: env('DATABASE_URL'),
    feedOrigin: process.env.BROADCAST_PUBLIC_ORIGIN,
    publish: (path, body) => publishedStates.set(path, body),
    withdraw: (path) => publishedStates.delete(path),
    now: () => nowMs(systemClock),
  });

// ISSUE-279: this process's event-loop delay, one log line a second, so a
// stalled test's evidence shows whether our server was starved in the
// window (a starved or stopped server writes no line at all). Timer drift,
// not monitorEventLoopDelay: Bun's histogram misses a blocked loop.
let lastTick = performance.now();
let worstDelay = 0;
setInterval(() => {
  const now = performance.now();
  worstDelay = Math.max(worstDelay, now - lastTick - 100);
  lastTick = now;
}, 100).unref();
setInterval(() => {
  process.stdout.write(
    `${JSON.stringify({ time: Math.round(performance.timeOrigin + performance.now()), event: 'e2e.event_loop', maxDelayMs: Math.round(worstDelay) })}\n`,
  );
  worstDelay = 0;
}, 1_000).unref();

await import('../../src/server/start');
// The app drains and closes its own resources on these signals; the capture
// and edge listeners must not keep the process alive after that.
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    void files.close();
    setTimeout(() => process.exit(0), 3000);
  });
