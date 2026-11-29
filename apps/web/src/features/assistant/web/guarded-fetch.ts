import { deadlineSignal, type Waits } from '@daisy/clock';
import { isPublicAddress } from './public-address';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type GuardedFetchLimits = {
  /** How long one page may take, redirects included. */
  readonly timeoutMs: number;
  /** The most of a body that is read. */
  readonly maxBytes: number;
  readonly maxRedirects: number;
};

export const guardedFetchLimits: GuardedFetchLimits = {
  timeoutMs: 15_000,
  maxBytes: 2_000_000,
  maxRedirects: 3,
};

export type GuardedPage =
  | { readonly ok: true; readonly url: string; readonly body: string }
  | {
      readonly ok: false;
      readonly reason: 'unreachable' | 'blocked' | 'not-a-page' | 'too-large';
    };

const TEXT_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain'];

/**
 * An address the server may request: HTTPS on its default port, a host name
 * (never an IP literal), no credentials. Returns the parsed URL or null.
 */
export function publicUrl(address: string): URL | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '') return null;
  if (url.username !== '' || url.password !== '') return null;
  const host = url.hostname;
  // An IP literal names a machine, not a site: [::1], 10.0.0.1, 2130706433.
  if (host.startsWith('[') || /^[\d.]+$/.test(host) || !host.includes('.'))
    return null;
  return url;
}

/**
 * Fetches one public web page for the Assistant. Every address, the first and
 * each redirect's, must be `publicUrl` and resolve only to public addresses
 * before it is requested; redirects are followed by hand so none skips the
 * check. No cookies or credentials are sent, the body is read to a cap, and
 * only HTML or plain text is accepted.
 *
 * The resolution check and the request resolve the name separately, so a name
 * whose answer changes between the two is not caught here. Production must
 * also deny private ranges at the network egress (see the fetch ADR).
 */
export function createGuardedFetch({
  fetch,
  resolve,
  waits,
  limits = guardedFetchLimits,
}: {
  readonly fetch: Fetch;
  /** Every address a host name resolves to. */
  readonly resolve: (host: string) => Promise<readonly string[]>;
  readonly waits: Waits;
  readonly limits?: GuardedFetchLimits;
}) {
  const allowed = async (url: URL): Promise<boolean> => {
    try {
      const addresses = await resolve(url.hostname);
      return addresses.length > 0 && addresses.every(isPublicAddress);
    } catch {
      return false;
    }
  };

  const readCapped = async (response: Response): Promise<string | null> => {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.length;
        if (size > limits.maxBytes) return null;
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
  };

  return async (address: string, signal: AbortSignal): Promise<GuardedPage> => {
    const bound = deadlineSignal(waits, limits.timeoutMs, signal);
    try {
      let url = publicUrl(address);
      for (let hop = 0; hop <= limits.maxRedirects; hop += 1) {
        if (!url || !(await allowed(url)))
          return { ok: false, reason: 'blocked' };
        const response = await fetch(url.href, {
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          signal: bound.signal,
          headers: {
            accept: 'text/html,application/xhtml+xml,text/plain;q=0.8',
            'user-agent': 'DaisyAssistant/1.0 (page reader)',
          },
        });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          await response.body?.cancel();
          if (!location) return { ok: false, reason: 'unreachable' };
          url = publicUrl(new URL(location, url).href);
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          return { ok: false, reason: 'unreachable' };
        }
        const type = (response.headers.get('content-type') ?? '')
          .split(';')[0]!
          .trim()
          .toLowerCase();
        if (!TEXT_TYPES.includes(type)) {
          await response.body?.cancel();
          return { ok: false, reason: 'not-a-page' };
        }
        const body = await readCapped(response);
        return body === null
          ? { ok: false, reason: 'too-large' }
          : { ok: true, url: url.href, body };
      }
      return { ok: false, reason: 'blocked' };
    } catch {
      return { ok: false, reason: 'unreachable' };
    } finally {
      bound.clear();
    }
  };
}
