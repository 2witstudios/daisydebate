import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { scrubEvent, type ScrubbableEvent } from './scrub-event';

setupRitewayBun();

describe('scrubEvent (ADR 0037)', () => {
  test('drops the request body, headers, cookies and query string', () => {
    const event: ScrubbableEvent = {
      request: {
        data: { username: 'sensitive' },
        headers: { cookie: 'session=secret' },
        query_string: 'token=abc',
        cookies: { session: 'secret' },
        url: 'https://daisy.invalid/rooms/create?invite=xyz',
        method: 'POST',
      },
    };
    const scrubbed = scrubEvent(event);
    assert({
      given: 'a request carrying body, headers, cookies and query',
      should: 'keep only the query-free path and the method',
      actual: scrubbed.request,
      expected: {
        url: 'https://daisy.invalid/rooms/create',
        method: 'POST',
      },
    });
  });

  test('reduces the user to the cuid2 id alone', () => {
    const event: ScrubbableEvent = {
      user: {
        id: 'm4t97chwn29kyca9aqt8yqk2',
        username: 'im-claire',
        email: 'claire@example.invalid',
        ip_address: '203.0.113.7',
      },
    };
    assert({
      given: 'a user carrying username, email and address',
      should: 'keep the application id only',
      actual: scrubEvent(event).user,
      expected: { id: 'm4t97chwn29kyca9aqt8yqk2' },
    });
  });

  test('drops the user entirely when no id is present', () => {
    assert({
      given: 'a user without an id',
      should: 'report no user at all',
      actual: scrubEvent({ user: { ip_address: '203.0.113.7' } }).user,
      expected: undefined,
    });
  });

  test('drops console breadcrumbs and keeps the rest', () => {
    const event = {
      breadcrumbs: [
        { category: 'console', message: 'token=abc' },
        { category: 'navigation', message: '/rooms' },
      ],
    };
    assert({
      given: 'console and navigation breadcrumbs',
      should: 'keep only navigation',
      actual: scrubEvent(event).breadcrumbs,
      expected: [{ category: 'navigation', message: '/rooms' }],
    });
  });

  test('keeps fields it does not know about', () => {
    const event = {
      event_id: 'e5bf8712',
      tags: { requestId: 'r1', environment: 'production' },
      exception: { values: [{ type: 'Error' }] },
    };
    const scrubbed = scrubEvent(event);
    assert({
      given: 'an event with tags and an exception',
      should: 'pass them through untouched',
      actual: {
        eventId: scrubbed.event_id,
        tags: scrubbed.tags,
        exception: scrubbed.exception,
      },
      expected: {
        eventId: 'e5bf8712',
        tags: { requestId: 'r1', environment: 'production' },
        exception: { values: [{ type: 'Error' }] },
      },
    });
  });

  test('replaces every exception message with a marker, keeping the type and stack', () => {
    // The reported case: a Drizzle query error whose message carries the
    // bound parameters (both addresses of an email change), flattened into
    // the exception chain the vendor serializes.
    const event = {
      exception: {
        values: [
          {
            type: 'Error',
            value:
              'Failed to complete email change with params: (claire@example.invalid, new-claire@example.invalid)',
            stacktrace: {
              frames: [
                {
                  function: 'completeEmailChange',
                  filename: 'app://database.ts',
                },
              ],
            },
            mechanism: { type: 'generic', handled: false },
          },
        ],
      },
    };
    const scrubbed = scrubEvent(event);
    const entry = (
      scrubbed.exception as
        | {
            values: Array<{
              type?: string;
              value?: string;
              stacktrace?: unknown;
            }>;
          }
        | undefined
    )?.values?.[0];
    assert({
      given: 'an exception message carrying bound parameters',
      should: 'deliver no part of the message',
      actual: entry === undefined ? undefined : entry.value,
      expected: '[scrubbed]',
    });
    assert({
      given: 'the same exception entry',
      should: 'keep the class name, the stack frames and the mechanism',
      actual: {
        type: entry === undefined ? undefined : entry.type,
        frames:
          entry === undefined
            ? undefined
            : (entry.stacktrace as { frames?: unknown[] })?.frames?.length,
        mechanism: entry !== undefined && 'mechanism' in entry,
      },
      expected: { type: 'Error', frames: 1, mechanism: true },
    });
  });

  test('scrubs the whole linked-cause chain, not only the outermost error', () => {
    const event = {
      exception: {
        values: [
          { type: 'AppError', value: 'DATABASE_WRITE', causeHandled: true },
          {
            type: 'DrizzleQueryError',
            value: "update actor set email = 'ima@example.invalid' where ...",
          },
        ],
      },
    };
    const scrubbed = scrubEvent(event) as {
      exception: { values: Array<{ value?: string; type?: string }> };
    };
    assert({
      given: 'an exception chain whose inner cause carries the statement',
      should: 'replace every entry’s message and keep every type',
      actual: scrubbed.exception.values.map((entry) => ({
        type: entry.type,
        value: entry.value,
      })),
      expected: [
        { type: 'AppError', value: '[scrubbed]' },
        { type: 'DrizzleQueryError', value: '[scrubbed]' },
      ],
    });
  });

  test('a chain entry without a message stays without one', () => {
    const event = {
      exception: { values: [{ type: 'Error', stacktrace: { frames: [] } }] },
    };
    const scrubbed = scrubEvent(event) as {
      exception: { values: Array<Record<string, unknown>> };
    };
    assert({
      given: 'an exception entry with no value field',
      should: 'not invent a message field',
      actual:
        scrubbed.exception.values.length === 1 &&
        'value' in (scrubbed.exception.values[0] ?? {}),
      expected: false,
    });
  });

  test('never mutates the event it receives', () => {
    const event = {
      request: { data: { secret: 'yes' }, url: '/x?a=1' },
      user: { id: 'u1', email: 'x@example.invalid' },
      breadcrumbs: [{ category: 'console', message: 'leak' }],
    };
    const before = structuredClone(event);
    scrubEvent(event);
    assert({
      given: 'the original event after scrubbing',
      should: 'be unchanged',
      actual: event,
      expected: before,
    });
  });

  test('passes absent request, user and breadcrumbs through as they were', () => {
    assert({
      given: 'an event with no request, user or breadcrumbs',
      should: 'keep those fields absent rather than inventing them',
      actual: scrubEvent({ tags: { x: '1' } }),
      expected: { tags: { x: '1' } },
    });
  });
});

describe('scrubEvent on the sign-in confirmation page (LAUNCH-3)', () => {
  const token = 'Zm9vYmFyLW1hZ2ljLWxpbmstdG9rZW4tZml4dHVyZQ';
  const page = `/auth/confirm?token=${token}&callbackURL=%2Flobby`;
  const scrubbed = scrubEvent({
    transaction: `GET ${page}`,
    request: { url: `https://daisy.example${page}#top` },
    contexts: {
      trace: { data: { 'http.target': page, 'next.span_name': `GET ${page}` } },
    },
    tags: { url: `https://daisy.example${page}` },
    breadcrumbs: [
      {
        category: 'navigation',
        data: { from: page, to: '/lobby?welcome=1' },
      },
      {
        category: 'fetch',
        data: {
          method: 'POST',
          url: 'https://daisy.example/auth/confirm',
          'http.query': `token=${token}`,
          'http.fragment': 'top',
          status_code: 303,
        },
      },
      { category: 'ui.click', message: `opened https://daisy.example${page}` },
    ],
  });

  test('no field carries the token', () => {
    assert({
      given:
        'an error event whose transaction, trace data, tags and navigation, fetch and click breadcrumbs carry the confirmation URL',
      should: 'carry the magic-link token nowhere',
      actual: JSON.stringify(scrubbed).includes(token),
      expected: false,
    });
  });

  test('the breadcrumbs stay diagnosable', () => {
    assert({
      given: 'the same event',
      should: 'keep each breadcrumb with its path, method and status',
      actual: scrubbed.breadcrumbs as unknown,
      expected: [
        {
          category: 'navigation',
          data: { from: '/auth/confirm', to: '/lobby' },
        },
        {
          category: 'fetch',
          data: {
            method: 'POST',
            url: 'https://daisy.example/auth/confirm',
            status_code: 303,
          },
        },
        {
          category: 'ui.click',
          message: 'opened https://daisy.example/auth/confirm',
        },
      ],
    });
  });

  test('the route and request stay diagnosable', () => {
    assert({
      given: 'the same event',
      should: 'keep the transaction, request and trace paths without queries',
      actual: [
        scrubbed.transaction,
        scrubbed.request,
        scrubbed.contexts,
      ] as unknown,
      expected: [
        'GET /auth/confirm',
        { url: 'https://daisy.example/auth/confirm' },
        {
          trace: {
            data: {
              'http.target': '/auth/confirm',
              'next.span_name': 'GET /auth/confirm',
            },
          },
        },
      ],
    });
  });
});

describe('scrubEvent and stack frames', () => {
  const token = 'Zm9vYmFyLW1hZ2ljLWxpbmstdG9rZW4tZml4dHVyZQ';
  const sourceFrame = {
    filename: 'webpack-internal:///next-app-loader.js?name=app%2Fpage',
    module: 'next-app-loader.js?name=app%2Fpage',
    context_line: 'const re = /[?#]/; a/b?c:d',
    pre_context: ['const u = "/x?y";'],
  };
  const pageFrame = {
    filename: `https://daisy.example/lobby?token=${token}`,
    abs_path: `https://daisy.example/lobby?token=${token}#top`,
  };
  const scrubbed = scrubEvent({
    exception: {
      values: [
        { type: 'Error', stacktrace: { frames: [sourceFrame, pageFrame] } },
      ],
    },
    debug_meta: { images: [{ code_file: '/app/x.js?v=1' }] },
  });

  test('source lines, module ids and debug images pass through whole', () => {
    assert({
      given:
        'a frame whose source line and module id hold `?`, and debug images',
      should: 'pass them through unchanged, so source maps still match',
      actual: [
        scrubbed.exception?.values?.[0]?.['stacktrace'],
        scrubbed['debug_meta'],
      ] as unknown,
      expected: [
        {
          frames: [
            sourceFrame,
            {
              filename: 'https://daisy.example/lobby',
              abs_path: 'https://daisy.example/lobby',
            },
          ],
        },
        { images: [{ code_file: '/app/x.js?v=1' }] },
      ],
    });
  });

  test('frame rules hold only inside a stack trace', () => {
    const outside = scrubEvent({
      extra: {
        module: `/auth/confirm?token=${token}`,
        filename: `/auth/confirm?token=${token}`,
        debug_meta: `/auth/confirm?token=${token}`,
        stacktrace: { module: `/auth/confirm?token=${token}` },
      },
      breadcrumbs: [
        {
          category: 'http',
          data: {
            filename: `auth/confirm?token=${token}`,
            stacktrace: { context_line: `/auth/confirm?token=${token}` },
          },
        },
      ],
    });
    assert({
      given:
        'frame-named keys, and keys named `stacktrace` and `debug_meta`, outside the exception and threads',
      should: 'get the ordinary rule and carry the token nowhere',
      actual: JSON.stringify(outside).includes(token),
      expected: false,
    });
  });

  test('a frame that names the page by its web URL loses the query', () => {
    assert({
      given:
        "a browser frame whose file is the page's own URL (`location.href`) with a token",
      should: 'carry the token nowhere',
      actual: JSON.stringify(scrubbed).includes(token),
      expected: false,
    });
  });
});

describe('scrubEvent on a transaction-shaped event', () => {
  const token = 'tokentokentoken';
  const url = `https://daisy.example/watch/r1/link?token=${token}`;
  const scrubbed: unknown = scrubEvent({
    transaction: `GET /watch/r1/link?token=${token}`,
    request: { url, query_string: `token=${token}`, headers: { a: 'b' } },
    contexts: {
      trace: {
        trace_id: 't',
        data: {
          'http.target': `/watch/r1/link?token=${token}`,
          'http.url': url,
          'http.query': `token=${token}`,
          'next.route': '/watch/[roundId]/link',
        },
      },
    },
    spans: [
      {
        span_id: 's',
        data: { 'url.full': url, 'url.query': `token=${token}`, keep: 'this' },
      },
    ],
  });

  test('no query survives anywhere in a transaction', () => {
    assert({
      given: 'a transaction whose server span recorded a token-bearing URL',
      should: 'carry the token nowhere',
      actual: JSON.stringify(scrubbed).includes(token),
      expected: false,
    });
  });

  test('the route stays diagnosable', () => {
    assert({
      given: 'the same transaction',
      should: 'keep the paths and every other attribute',
      actual: scrubbed,
      expected: {
        transaction: 'GET /watch/r1/link',
        request: { url: 'https://daisy.example/watch/r1/link' },
        user: undefined,
        breadcrumbs: undefined,
        exception: undefined,
        contexts: {
          trace: {
            trace_id: 't',
            data: {
              'http.target': '/watch/r1/link',
              'http.url': 'https://daisy.example/watch/r1/link',
              'next.route': '/watch/[roundId]/link',
            },
          },
        },
        spans: [
          {
            span_id: 's',
            data: {
              'url.full': 'https://daisy.example/watch/r1/link',
              keep: 'this',
            },
          },
        ],
      },
    });
  });
});
