import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { noopErrorReporter } from '@daisy/observability';
import {
  createRecordingLogger,
  silentLogger,
} from '../../../server/test-loggers.test-support';
import { logsLeakSecrets } from '../log-leaks.test-support';
import { createConfirmHandlers } from './confirm';

setupRitewayBun();

const token = 'a'.repeat(32);

/** Better Auth answering a verify: an absolute redirect on the public origin. */
const handlers = (location: string) =>
  createConfirmHandlers({
    logger: silentLogger,
    reporter: noopErrorReporter,
    auth: () => ({
      config: { PUBLIC_APP_URL: 'https://daisy.invalid' },
      handler: async () =>
        new Response(null, {
          status: 302,
          headers: { location, 'set-cookie': 'session=value; Path=/' },
        }),
    }),
  });

const post = (headers: Record<string, string>) =>
  // The request as Next sees it behind a TLS terminator: plain HTTP.
  new Request('http://internal.invalid/auth/confirm', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    body: new URLSearchParams({ token, callbackURL: '/ranked' }).toString(),
  });

describe('confirm submit when the forwarded auth request fails', () => {
  const throwingHandlers = createConfirmHandlers({
    logger: silentLogger,
    reporter: noopErrorReporter,
    auth: () => ({
      config: { PUBLIC_APP_URL: 'https://daisy.invalid' },
      handler: async () => {
        throw new Error('redis://secret-host unreachable');
      },
    }),
  });

  test('renders a retryable page instead of propagating the failure', async () => {
    const response = await throwingHandlers.POST(
      post({ origin: 'https://daisy.invalid' }),
    );
    const body = await response.text();
    assert({
      given: 'the composed auth handler throwing (a real outage)',
      should:
        'answer a safe 503 confirm page, retryable, with no internal detail',
      actual: {
        status: response.status,
        retryAfter: response.headers.get('retry-after'),
        leaks: body.includes('redis://secret-host'),
      },
      expected: { status: 503, retryAfter: '5', leaks: false },
    });
  });
});

describe('confirm submit behind TLS termination', () => {
  test('keeps the destination when the target is on the public origin', async () => {
    const response = await handlers(
      'https://daisy.invalid/ranked?tab=open',
    ).POST(post({ origin: 'https://daisy.invalid' }));
    assert({
      given:
        'an absolute HTTPS redirect from the auth handler for a request the app sees as HTTP',
      should:
        'redirect to the same path and query and carry the session cookie',
      actual: [
        response.status,
        response.headers.get('location'),
        response.headers.getSetCookie(),
      ],
      expected: [303, '/ranked?tab=open', ['session=value; Path=/']],
    });
  });

  test('still refuses a foreign target', async () => {
    const response = await handlers('https://evil.example/steal').POST(
      post({ origin: 'https://daisy.invalid' }),
    );
    assert({
      given: 'a redirect to another origin',
      should: 'fall back to the lobby',
      actual: [response.status, response.headers.get('location')],
      expected: [303, '/lobby'],
    });
  });

  test('accepts the null origin a no-referrer form sends from the same origin', async () => {
    const same = await handlers('/ranked').POST(
      post({ origin: 'null', 'sec-fetch-site': 'same-origin' }),
    );
    const cross = await handlers('/ranked').POST(
      post({ origin: 'null', 'sec-fetch-site': 'cross-site' }),
    );
    assert({
      given: 'Origin null from same-origin and cross-site senders',
      should: 'redirect the first and refuse the second with 403',
      actual: [same.status, cross.status],
      expected: [303, 403],
    });
  });
});

describe('confirm destinations never return to sign-in, auth or api routes (ISSUE-167)', () => {
  test('forwards returnable destinations to the redemption, not auth or api routes', async () => {
    const forwarded: URL[] = [];
    const recording = createConfirmHandlers({
      logger: silentLogger,
      reporter: noopErrorReporter,
      auth: () => ({
        config: { PUBLIC_APP_URL: 'https://daisy.invalid' },
        handler: async (request: Request) => {
          forwarded.push(new URL(request.url));
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://daisy.invalid/lobby',
              'set-cookie': 'session=value; Path=/',
            },
          });
        },
      }),
    });
    await recording.POST(
      new Request('https://daisy.invalid/auth/confirm', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://daisy.invalid',
        },
        body: new URLSearchParams({
          token,
          callbackURL: '/api/auth/sign-out',
          newUserCallbackURL: '/sign-in',
        }).toString(),
      }),
    );
    assert({
      given:
        'a submitted form whose destinations name an api route and the sign-in page',
      should:
        'forward the lobby and the username onboarding page to the redemption instead',
      actual: {
        callbackURL: forwarded[0]?.searchParams.get('callbackURL'),
        newUserCallbackURL:
          forwarded[0]?.searchParams.get('newUserCallbackURL'),
      },
      expected: {
        callbackURL: '/lobby',
        newUserCallbackURL: '/onboarding/age',
      },
    });
  });

  test('a same-origin success redirect to an api route lands on the lobby', async () => {
    const response = await handlers(
      'https://daisy.invalid/api/account/sessions',
    ).POST(post({ origin: 'https://daisy.invalid' }));
    assert({
      given: "a signed-in redirect to the public origin's own /api route",
      should: 'send the new session to the lobby instead',
      actual: [response.status, response.headers.get('location')],
      expected: [303, '/lobby'],
    });
  });
});

describe('the sign-in confirmation page in the logs (LAUNCH-3)', () => {
  test('no log entry of a view, a redemption or a failed redemption holds the magic-link token', async () => {
    const { recorded, logger } = createRecordingLogger();
    let answer: 'signed-in' | 'outage' = 'signed-in';
    const confirm = createConfirmHandlers({
      logger,
      reporter: noopErrorReporter,
      auth: () => ({
        config: { PUBLIC_APP_URL: 'https://daisy.invalid' },
        handler: async () => {
          if (answer === 'outage') throw new Error('provider down');
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://daisy.invalid/lobby',
              'set-cookie': 'session=value; Path=/',
            },
          });
        },
      }),
    });
    const page = `http://internal.invalid/auth/confirm?token=${token}&callbackURL=%2Flobby`;
    const statuses = [
      (await confirm.GET(new Request(page))).status,
      (await confirm.HEAD(new Request(page, { method: 'HEAD' }))).status,
      (await confirm.POST(post({ origin: 'https://daisy.invalid' }))).status,
    ];
    answer = 'outage';
    statuses.push(
      (await confirm.POST(post({ origin: 'https://daisy.invalid' }))).status,
    );
    assert({
      given:
        'GET and HEAD of the emailed link, a redemption, and a redemption during an outage',
      should: 'log each request while no entry carries the token',
      actual: [
        statuses,
        recorded
          .map((entry) => entry.event)
          .includes('auth.magic_link.verified'),
        logsLeakSecrets(recorded, [token]),
      ],
      expected: [[200, 200, 303, 503], true, false],
    });
  });
});
