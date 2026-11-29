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
 * A run of text no URL can span. Whitespace, `"`, `<`, `>` and backticks bound
 * it, because a URL holds each only percent-encoded. An apostrophe may stand
 * unencoded in a URL path (`/o'brien?token=…`), so it never bounds a token.
 */
const TOKEN = /[^\s"<>`]+/g;

/**
 * One token, cut at the first `?` or `#` that follows a `/`: whatever precedes
 * it, from `scheme://` to a relative `auth/confirm` after `:`, `;` or `>`, is a
 * URL or a path, and what follows is its query or fragment. A token with no
 * slash before its `?` ("ready?") is left whole. One left-to-right pass, so a
 * long client-chosen path costs linear time whatever its separators.
 */
const cutToken = (token: string): string => {
  let slash = false;
  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if (character === '/') slash = true;
    else if (slash && (character === '?' || character === '#'))
      return token.slice(0, index) + closingQuote(token);
  }
  return token;
};

/** A single-quoted token keeps its closing quote once its query is cut. */
const closingQuote = (token: string) =>
  token.length > 1 && token.startsWith("'") && token.endsWith("'") ? "'" : '';

/** Every URL or path in the text, without its query or fragment. */
export const withoutUrlQueries = (text: string): string =>
  text.replace(TOKEN, cutToken);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/**
 * Where the URL rule bends, by position in the value: `untouched` keys pass
 * through whole, `webOnly` keys are cut only when they hold an `http(s)://`
 * URL, beneath a key in `beneath` the policy it names applies, and beneath any
 * other key `rest` applies (this policy itself when absent). Arrays keep the
 * policy of the key that holds them.
 */
export type UrlScrubPolicy = {
  readonly untouched: ReadonlySet<string>;
  readonly webOnly: ReadonlySet<string>;
  readonly beneath: ReadonlyMap<string, UrlScrubPolicy>;
  readonly rest?: UrlScrubPolicy;
};

/** The ordinary rule, with no exemption anywhere. */
export const EVERYWHERE: UrlScrubPolicy = {
  untouched: new Set(),
  webOnly: new Set(),
  beneath: new Map(),
};

const cutAtQuery = (value: string) => value.split(/[?#]/)[0]!;

/** One keyed value: a URL key loses everything from its first `?` or `#`. */
const scrubEntry = (
  key: string,
  value: unknown,
  policy: UrlScrubPolicy,
): unknown => {
  if (policy.untouched.has(key)) return value;
  if (policy.webOnly.has(key) && typeof value === 'string')
    return /^https?:\/\//i.test(value) ? cutAtQuery(value) : value;
  if (URL_KEYS.has(key) && typeof value === 'string')
    return withoutUrlQueries(cutAtQuery(value));
  return scrubUrls(value, policy.beneath.get(key) ?? policy.rest ?? policy);
};

/**
 * The value with no query or fragment left on any URL it holds, at any depth:
 * query-only keys are dropped, URL keys are cut at their query, and every
 * other string has each URL in it cut, as `policy` allows. Every non-string
 * value passes through.
 */
export function scrubUrls(
  value: unknown,
  policy: UrlScrubPolicy = EVERYWHERE,
): unknown {
  if (typeof value === 'string') return withoutUrlQueries(value);
  if (Array.isArray(value))
    return value.map((entry) => scrubUrls(entry, policy));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !QUERY_KEYS.has(key))
      .map(([key, entry]) => [key, scrubEntry(key, entry, policy)]),
  );
}
