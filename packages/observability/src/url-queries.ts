/**
 * LAUNCH-3: a query string or fragment can carry a credential (the sign-in
 * confirmation page's magic-link token, a Round link token), so no URL leaves
 * a telemetry adapter with one, whichever field the vendor SDK chose to put it
 * in. Pure: nothing here reads the clock, the environment or the network, and
 * the input is never mutated.
 */

/** Keys that hold a whole URL or path, query included (Next's `http.target` does). */
const URL_KEYS = new Set([
  'http.target',
  'http.url',
  'url',
  'url.full',
  'url.path',
  'sentry.segment.name',
  'from',
  'to',
]);

/** Keys that hold nothing but a query or a fragment: dropped outright. */
const QUERY_KEYS = new Set([
  'http.query',
  'http.fragment',
  'url.query',
  'url.fragment',
  'query_string',
]);

/**
 * An absolute URL (`scheme://…`) or an absolute path (`/…`) that starts a
 * string or follows a separator, then its query or fragment. Group 1 is the
 * URL without them.
 */
const URL_WITH_QUERY =
  /(?<![^\s"'(<=,[])((?:[a-z][a-z0-9+.-]*:\/\/|\/)[^\s?#"'<>]*)[?#][^\s"'<>]*/gi;

/** Every URL or path in the text, without its query or fragment. */
export const withoutUrlQueries = (text: string): string =>
  text.replace(URL_WITH_QUERY, '$1');

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** One keyed value: a URL key loses everything from its first `?` or `#`. */
const scrubEntry = (key: string, value: unknown): unknown =>
  URL_KEYS.has(key) && typeof value === 'string'
    ? withoutUrlQueries(value.split(/[?#]/)[0]!)
    : scrubUrls(value);

/**
 * The value with no query or fragment left on any URL it holds, at any depth:
 * query-only keys are dropped, URL keys are cut at their query, and every
 * other string has each URL in it cut. Everything else passes through.
 */
export function scrubUrls(value: unknown): unknown {
  if (typeof value === 'string') return withoutUrlQueries(value);
  if (Array.isArray(value)) return value.map(scrubUrls);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !QUERY_KEYS.has(key))
      .map(([key, entry]) => [key, scrubEntry(key, entry)]),
  );
}
