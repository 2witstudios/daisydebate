import { virtualClock } from '@daisy/clock/testing';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createBraveSearch } from './search-brave';

setupRitewayBun();

const searching = (answer: () => Response) => {
  const calls: { url: URL; headers: Record<string, string> }[] = [];
  const search = createBraveSearch({
    apiKey: 'key-1',
    waits: virtualClock(),
    fetch: async (url, init) => {
      calls.push({
        url: new URL(url),
        headers: init.headers as Record<string, string>,
      });
      return answer();
    },
  });
  const run = (recencyDays: number | null = null) =>
    search({
      query: 'transit cuts ridership',
      recencyDays,
      signal: new AbortController().signal,
    }).then(
      (results) => results,
      (error: { code?: string }) => error.code,
    );
  return { calls, run };
};

describe('Brave search', () => {
  test('a search', async () => {
    const { calls, run } = searching(() =>
      Response.json({
        web: {
          results: [
            {
              title: 'Transit <strong>cuts</strong>',
              url: 'https://www.news.example/transit',
              description: 'Ridership  fell <strong>12%</strong>.',
              page_age: '2026-09-01T08:30:00',
              extra: 'ignored',
            },
            { title: 'Local', url: 'http://10.0.0.5/admin' },
            { title: 'No date', url: 'https://b.example/p' },
          ],
        },
      }),
    );
    const results = await run(7);
    assert({
      given: 'three results, one of them an address the server would not fetch',
      should:
        'return the two fetchable ones as plain text, with the day where it is stated',
      actual: results,
      expected: [
        {
          title: 'Transit cuts',
          url: 'https://www.news.example/transit',
          site: 'news.example',
          publishedOn: '2026-09-01',
          snippet: 'Ridership fell 12%.',
        },
        {
          title: 'No date',
          url: 'https://b.example/p',
          site: 'b.example',
          publishedOn: null,
          snippet: '',
        },
      ],
    });
    assert({
      given: 'a search limited to the last week',
      should:
        'send only the query, with the key in a header and strict filtering',
      actual: [
        Object.fromEntries(calls[0]!.url.searchParams),
        calls[0]!.headers['x-subscription-token'],
        `${calls[0]!.url.origin}${calls[0]!.url.pathname}`,
      ],
      expected: [
        {
          q: 'transit cuts ridership',
          count: '8',
          safesearch: 'strict',
          freshness: 'pw',
        },
        'key-1',
        'https://api.search.brave.com/res/v1/web/search',
      ],
    });
  });

  test('failures', async () => {
    assert({
      given:
        'a refused key, an answer that is not JSON, and an answer with no results',
      should:
        'fail the first two as infrastructure and return nothing for the third',
      actual: [
        await searching(() => new Response('no', { status: 401 })).run(),
        await searching(() => new Response('<html>')).run(),
        await searching(() => Response.json({})).run(),
      ],
      expected: ['INFRASTRUCTURE', 'INFRASTRUCTURE', []],
    });
  });
});
