import { z } from 'zod';
import { deadlineSignal, type Waits } from '@daisy/clock';
import { createAppError } from '@daisy/errors';
import { publicUrl } from './guarded-fetch';
import type { WebPorts, WebSearchResult } from './web';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const RESULTS = 8;
const TIMEOUT_MS = 10_000;

/** Only what is read. Everything else in the answer is ignored. */
const answerSchema = z.looseObject({
  web: z
    .looseObject({
      results: z.array(
        z.looseObject({
          title: z.string(),
          url: z.string(),
          description: z.string().optional(),
          page_age: z.string().optional(),
        }),
      ),
    })
    .optional(),
});

/** The service's freshness filter for "within this many days". */
const freshnessOf = (days: number | null): string | null => {
  if (days === null) return null;
  if (days <= 1) return 'pd';
  if (days <= 7) return 'pw';
  if (days <= 31) return 'pm';
  return 'py';
};

const plain = (text: string) =>
  text
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Web search through the Brave Search API: one GET with the subscription key
 * in a header, no SDK. The query is the only thing sent: never the member's
 * identity, document text or conversation. A result whose address the server
 * would not fetch is dropped, so every address returned is one that may be
 * fetched. Any failure is an INFRASTRUCTURE error that names the status only.
 */
export const createBraveSearch =
  ({
    apiKey,
    fetch,
    waits,
  }: {
    readonly apiKey: string;
    readonly fetch: Fetch;
    readonly waits: Waits;
  }): WebPorts['search'] =>
  async ({ query, recencyDays, signal }) => {
    const url = new URL(ENDPOINT);
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(RESULTS));
    url.searchParams.set('safesearch', 'strict');
    const freshness = freshnessOf(recencyDays);
    if (freshness) url.searchParams.set('freshness', freshness);
    const bound = deadlineSignal(waits, TIMEOUT_MS, signal);
    try {
      let response: Response;
      try {
        response = await fetch(url.href, {
          method: 'GET',
          signal: bound.signal,
          headers: {
            accept: 'application/json',
            'x-subscription-token': apiKey,
          },
        });
      } catch (cause) {
        throw createAppError('INFRASTRUCTURE', 'Web search unreachable', cause);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw createAppError(
          'INFRASTRUCTURE',
          `Web search answered ${response.status}`,
        );
      }
      const parsed = answerSchema.safeParse(
        await response.json().catch(() => null),
      );
      if (!parsed.success)
        throw createAppError(
          'INFRASTRUCTURE',
          'Web search answered an unexpected shape',
        );
      return (parsed.data.web?.results ?? []).flatMap(
        (result): WebSearchResult[] => {
          const address = publicUrl(result.url);
          if (!address) return [];
          return [
            {
              title: plain(result.title).slice(0, 200),
              url: address.href,
              site: address.hostname.replace(/^www\./, ''),
              publishedOn:
                /^\d{4}-\d{2}-\d{2}/.exec(result.page_age ?? '')?.[0] ?? null,
              snippet: plain(result.description ?? '').slice(0, 400),
            },
          ];
        },
      );
    } finally {
      bound.clear();
    }
  };
