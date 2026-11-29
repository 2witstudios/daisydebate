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
 * An absolute URL, wherever it starts: `scheme://` delimits it. Group 1 drops
 * its query. The lookbehind tries each run of scheme characters once, so a
 * long attacker-chosen path cannot make the scan quadratic.
 */
const ABSOLUTE_WITH_QUERY =
  /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>`]*)[?#][^\s"'<>`]*/gi;

/**
 * A path holding at least one `/` (`/auth/confirm`, `auth/confirm`) that starts
 * where no path character could precede it (after `:`, `>`, `|`, `;`, `]`, a
 * quote or a space), then its query or fragment. Group 1 drops them.
 */
const PATH_WITH_QUERY =
  /(?<![\w.~%/-])((?:[\w.~%-]+)?\/[^\s?#"'<>`]*)[?#][^\s"'<>`]*/g;

/** Every URL or path in the text, without its query or fragment. */
export const withoutUrlQueries = (text: string): string =>
  text.replace(ABSOLUTE_WITH_QUERY, '$1').replace(PATH_WITH_QUERY, '$1');

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** One keyed value: a URL key loses everything from its first `?` or `#`. */
const scrubEntry = (
  key: string,
  value: unknown,
  untouched: ReadonlySet<string>,
): unknown =>
  untouched.has(key)
    ? value
    : URL_KEYS.has(key) && typeof value === 'string'
      ? withoutUrlQueries(value.split(/[?#]/)[0]!)
      : scrubUrls(value, untouched);

/**
 * The value with no query or fragment left on any URL it holds, at any depth:
 * query-only keys are dropped, URL keys are cut at their query, and every
 * other string has each URL in it cut. Keys in `untouched` (source code in
 * stack frames, which is not a URL) pass through whole, as does every
 * non-string value.
 */
export function scrubUrls(
  value: unknown,
  untouched: ReadonlySet<string> = new Set(),
): unknown {
  if (typeof value === 'string') return withoutUrlQueries(value);
  if (Array.isArray(value))
    return value.map((entry) => scrubUrls(entry, untouched));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !QUERY_KEYS.has(key))
      .map(([key, entry]) => [key, scrubEntry(key, entry, untouched)]),
  );
}
