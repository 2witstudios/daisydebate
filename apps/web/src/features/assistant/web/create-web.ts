import type { Waits } from '@daisy/clock';
import { createGuardedFetch } from './guarded-fetch';
import { extractPage } from './page-extract';
import { createBraveSearch } from './search-brave';
import type { WebPorts } from './web';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The web port over its two adapters: the search service and the guarded
 * fetch. With no search key there is no web research at all, so the Assistant
 * never fetches pages it could not have found.
 */
export function createWeb({
  searchKey,
  fetch,
  resolve,
  waits,
}: {
  readonly searchKey: string | undefined;
  readonly fetch: Fetch;
  readonly resolve: (host: string) => Promise<readonly string[]>;
  readonly waits: Waits;
}): WebPorts | null {
  if (!searchKey) return null;
  const guarded = createGuardedFetch({ fetch, resolve, waits });
  return {
    search: createBraveSearch({ apiKey: searchKey, fetch, waits }),
    async fetchPage({ url, signal }) {
      const fetched = await guarded(url, signal);
      return fetched.ok
        ? { ok: true, page: extractPage(fetched.body, fetched.url) }
        : fetched;
    },
  };
}
