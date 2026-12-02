import { virtualClock } from '@daisy/clock/testing';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { createGuardedFetch, publicUrl } from './guarded-fetch';
import { isPublicAddress } from './public-address';

setupRitewayBun();

const page = (body = '<p>Hello</p>', type = 'text/html; charset=utf-8') =>
  new Response(body, { headers: { 'content-type': type } });
const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { location } });
const fetching = (
  answers: Record<string, () => Response>,
  dns: Record<string, readonly string[]> = {},
) => {
  const requested: string[] = [];
  const get = createGuardedFetch({
    waits: virtualClock(),
    resolve: async (host) => dns[host] ?? ['93.184.216.34'],
    fetch: async (url) => {
      requested.push(url);
      return (answers[url] ?? (() => new Response(null, { status: 404 })))();
    },
    limits: { timeoutMs: 1_000, maxBytes: 20, maxRedirects: 2 },
  });
  return {
    requested,
    get: async (url: string) => {
      const result = await get(url, new AbortController().signal);
      return result.ok ? 'ok' : result.reason;
    },
  };
};

describe('isPublicAddress', () => {
  test('addresses of the server’s own networks', () => {
    const inside = [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fdaa:0:1::3',
      'ff02::1',
      '::ffff:10.0.0.1',
      '::ffff:127.0.0.1',
      '2001:db8::1',
      'not-an-address',
      '1.2.3',
      '999.1.1.1',
    ];
    assert({
      given:
        'loopback, private, link-local, NAT, unique-local, multicast, mapped, documentation and malformed addresses',
      should: 'call none of them public',
      actual: inside.filter(isPublicAddress),
      expected: [],
    });
  });

  test('public addresses', () => {
    assert({
      given:
        'ordinary public IPv4 and IPv6 addresses, and the edges of the private ranges',
      should: 'call each public',
      actual: [
        '93.184.216.34',
        '8.8.8.8',
        '172.15.0.1',
        '172.32.0.1',
        '100.63.0.1',
        '2606:4700:4700::1111',
        '::ffff:8.8.8.8',
      ].map(isPublicAddress),
      expected: [true, true, true, true, true, true, true],
    });
  });
});

describe('publicUrl', () => {
  test('addresses it will not request', () => {
    assert({
      given:
        'plain HTTP, another port, credentials, IP literals, a bare host and a non-web scheme',
      should: 'refuse each',
      actual: [
        'http://example.org/',
        'https://example.org:8443/',
        'https://user:pass@example.org/',
        'https://127.0.0.1/',
        'https://[::1]/',
        'https://2130706433/',
        'https://localhost/',
        'file:///etc/passwd',
        'not a url',
      ].map((url) => publicUrl(url)?.href ?? null),
      expected: [null, null, null, null, null, null, null, null, null],
    });
  });
});

describe('guarded fetch', () => {
  test('a public page', async () => {
    const { get, requested } = fetching({
      'https://example.org/a': () => page(),
    });
    assert({
      given: 'an HTTPS page on a public address',
      should: 'fetch it once',
      actual: [await get('https://example.org/a'), requested],
      expected: ['ok', ['https://example.org/a']],
    });
  });

  test('a name that resolves inside', async () => {
    const { get, requested } = fetching(
      { 'https://internal.example/': () => page() },
      { 'internal.example': ['93.184.216.34', '10.0.0.5'] },
    );
    assert({
      given: 'a host one of whose addresses is private',
      should: 'refuse it without sending a request',
      actual: [await get('https://internal.example/'), requested],
      expected: ['blocked', []],
    });
  });

  test('a redirect inside', async () => {
    const { get, requested } = fetching(
      {
        'https://example.org/a': () =>
          redirect('https://metadata.example/latest'),
        'https://example.org/b': () => redirect('http://example.org/plain'),
        'https://metadata.example/latest': () => page('secret'),
      },
      { 'metadata.example': ['169.254.169.254'] },
    );
    assert({
      given:
        'a redirect to a host on a link-local address, and one to plain HTTP',
      should: 'stop at the redirect and never request the target',
      actual: [
        await get('https://example.org/a'),
        await get('https://example.org/b'),
        requested,
      ],
      expected: [
        'blocked',
        'blocked',
        ['https://example.org/a', 'https://example.org/b'],
      ],
    });
  });

  test('too many redirects', async () => {
    const { get } = fetching({
      'https://example.org/1': () => redirect('/2'),
      'https://example.org/2': () => redirect('/3'),
      'https://example.org/3': () => redirect('/4'),
      'https://example.org/4': () => page(),
    });
    assert({
      given: 'three redirects with a limit of two',
      should: 'give up',
      actual: await get('https://example.org/1'),
      expected: 'blocked',
    });
  });

  test('what is not a page', async () => {
    const { get } = fetching({
      'https://example.org/pdf': () => page('%PDF', 'application/pdf'),
      'https://example.org/big': () => page('x'.repeat(21)),
      'https://example.org/gone': () => new Response(null, { status: 500 }),
    });
    assert({
      given: 'a PDF, a body past the cap and a server error',
      should: 'refuse each with its reason',
      actual: [
        await get('https://example.org/pdf'),
        await get('https://example.org/big'),
        await get('https://example.org/gone'),
      ],
      expected: ['not-a-page', 'too-large', 'unreachable'],
    });
  });
});
