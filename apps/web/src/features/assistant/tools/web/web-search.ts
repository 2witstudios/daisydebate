import { z } from 'zod';
import { untrusted } from '../../prompt/untrusted';
import { refused, type Tool } from '../tool';

const input = z.strictObject({
  query: z
    .string()
    .trim()
    .min(2)
    .max(200)
    .describe(
      'What to search the web for. Write it as a search, not a question: the topic, the claim, a source’s name. Never put the member’s own text or anything private in it.',
    ),
  recencyDays: z
    .number()
    .int()
    .positive()
    .max(366)
    .nullable()
    .describe(
      'Only results from the last this-many days, or null for any date.',
    ),
});

export const NO_WEB = refused(
  'unavailable',
  'Web research is not available here. Work from the member’s drive, and say so if that is not enough.',
);

/** Finds pages on the web. Each address it returns may then be fetched. */
export const webSearch: Tool<z.infer<typeof input>> = {
  name: 'web_search',
  description:
    'Searches the web and returns up to 8 results: title, address, site, date and a snippet. A snippet is a lead, not evidence: fetch the page before relying on it. Only addresses that appeared here, or that the member wrote, can be fetched. Each turn has a small budget of web requests, so search deliberately.',
  input,
  effect: 'external',
  summary: () => 'Searching the web',
  async run({ query, recencyDays }, { ports, signal }) {
    if (!ports.web) return NO_WEB;
    const results = await ports.web.search({ query, recencyDays, signal });
    return {
      outcome: 'done',
      summary:
        results.length === 0
          ? 'Searched the web and found nothing'
          : `Searched the web and found ${results.length}`,
      text:
        results.length === 0
          ? 'The search returned nothing. Try other words or a wider date range.'
          : untrusted(
              'web search results',
              results
                .map(
                  (result) =>
                    `${result.title}\n  ${result.url}\n  ${result.site}${result.publishedOn ? `, ${result.publishedOn}` : ''}\n  ${result.snippet}`,
                )
                .join('\n'),
            ),
      remember: { urls: results.map((result) => result.url) },
    };
  },
};
