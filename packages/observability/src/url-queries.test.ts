import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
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

  test('leaves text without a URL alone', () => {
    assert({
      given: 'a question mark outside any URL, and a relative path segment',
      should: 'change nothing',
      actual: [
        withoutUrlQueries('Is the room ready?'),
        withoutUrlQueries('a/b?c'),
        withoutUrlQueries('web@1a2b3c4'),
      ],
      expected: ['Is the room ready?', 'a/b?c', 'web@1a2b3c4'],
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
