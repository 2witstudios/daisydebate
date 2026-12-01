import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { scrubSpan } from './scrub-span';
import { scrubUrls, withoutUrlQueries } from './url-queries';

setupRitewayBun();

describe('withoutUrlQueries (LAUNCH-3)', () => {
  test('cuts the query and fragment from every URL and path in a text', () => {
    assert({
      given: 'a span name, an absolute URL and a sentence naming both',
      should: 'keep each URL up to its query or fragment',
      actual: [
        withoutUrlQueries('GET /auth/confirm?token=abc'),
        withoutUrlQueries('https://daisy.example/auth/confirm?token=abc#top'),
        withoutUrlQueries(
          'redirect from "/auth/confirm?token=abc" to https://x.example/lobby?a=1 done',
        ),
      ],
      expected: [
        'GET /auth/confirm',
        'https://daisy.example/auth/confirm',
        'redirect from "/auth/confirm" to https://x.example/lobby done',
      ],
    });
  });

  test('cuts a URL however the text around it is punctuated', () => {
    const token = '?token=abc';
    const shapes = [
      `url:https://d.invalid/auth/confirm${token}`,
      `referrer:/auth/confirm${token}`,
      `fetch->/auth/confirm${token}`,
      `\`/auth/confirm${token}\``,
      `x|/auth/confirm${token}`,
      `[GET]/auth/confirm${token}`,
      `;/auth/confirm${token}`,
      `auth/confirm${token}`,
      `GET /auth/confirm${token}#top`,
      `opened https://daisy.example/o'brien${token}`,
      `'/auth/confirm${token}'`,
      `"https://daisy.example/auth/confirm${token}"`,
    ];
    assert({
      given:
        'the confirmation URL after a colon, an arrow, a backtick, a pipe, a bracket, a semicolon, or relative',
      should: 'leave the token in none of them',
      actual: shapes.filter((shape) =>
        withoutUrlQueries(shape).includes('abc'),
      ),
      expected: [],
    });
  });

  test('stays linear on a long client-chosen path, whatever its separators', () => {
    const shapes = [
      'GET /' + 'a'.repeat(80_000),
      'f'.repeat(80_000),
      '/' + ':/'.repeat(16_000),
      ';/'.repeat(16_000),
      'a://'.repeat(16_000),
      '|/a'.repeat(16_000),
    ];
    const scrubOnce = (shape: string) => {
      const started = performance.now();
      withoutUrlQueries(shape);
      scrubSpan({
        name: shape,
        attributes: { 'http.target': shape, 'next.span_name': shape },
      });
      return performance.now() - started;
    };
    // The fastest of three runs after a warm-up: a shared CI runner's JIT and
    // GC pauses add tens of milliseconds to one run, never to all three. The
    // quadratic scan took hundreds of milliseconds on every run.
    shapes.forEach(scrubOnce);
    const slowest = Math.max(
      ...shapes.map((shape) =>
        Math.min(scrubOnce(shape), scrubOnce(shape), scrubOnce(shape)),
      ),
    );
    assert({
      given:
        'request paths up to 80 KB, including the 32 KB `:/`, `;/`, `a://` and `|/` runs that made the regex scan quadratic',
      should: 'scrub each, text and span, in under 50 ms at best of three',
      actual: slowest < 50,
      expected: true,
    });
  });

  test('a quoted URL keeps its quotes; an apostrophe in a path stays in the URL', () => {
    assert({
      given:
        'single- and double-quoted confirmation URLs, and a path with an apostrophe',
      should: 'cut each query and keep the quoting around what is left',
      actual: [
        withoutUrlQueries("see '/auth/confirm?token=abc' now"),
        withoutUrlQueries('see "/auth/confirm?token=abc" now'),
        withoutUrlQueries("opened https://daisy.example/o'brien?token=abc"),
      ],
      expected: [
        "see '/auth/confirm' now",
        'see "/auth/confirm" now',
        "opened https://daisy.example/o'brien",
      ],
    });
  });

  test('leaves text without a URL alone', () => {
    assert({
      given: 'a question mark outside any URL, a release name and an email',
      should: 'change nothing',
      actual: [
        withoutUrlQueries('Is the room ready?'),
        withoutUrlQueries('web@1a2b3c4'),
        withoutUrlQueries('Why? Because.'),
      ],
      expected: ['Is the room ready?', 'web@1a2b3c4', 'Why? Because.'],
    });
  });
});

describe('scrubUrls (LAUNCH-3)', () => {
  test('drops query-only keys and cuts URL keys at any depth, without mutation', () => {
    const value = {
      data: {
        'url.full': 'https://daisy.example/auth/confirm?token=abc',
        'url.path': 'auth/confirm?token=abc',
        'url.query': 'token=abc',
        'http.fragment': 'top',
        list: ['/auth/confirm?token=abc', 7, null],
        count: 2,
      },
    };
    const scrubbed = scrubUrls(value);
    assert({
      given: 'nested URL keys, a query key, a fragment key and a list',
      should: 'keep only query-free URLs and every other value',
      actual: [scrubbed, value.data['url.query']],
      expected: [
        {
          data: {
            'url.full': 'https://daisy.example/auth/confirm',
            'url.path': 'auth/confirm',
            list: ['/auth/confirm', 7, null],
            count: 2,
          },
        },
        'token=abc',
      ],
    });
  });
});
