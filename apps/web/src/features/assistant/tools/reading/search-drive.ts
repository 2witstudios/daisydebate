import { z } from 'zod';
import type { Tool } from '../tool';

const input = z.strictObject({
  words: z
    .string()
    .min(1)
    .max(200)
    .describe(
      'Two to four distinctive words. Every word must appear, so fewer words find more. Names and exact terms work best; there is no stemming.',
    ),
  page: z.number().int().min(0).max(20).describe('0 for the first 20 hits.'),
});

/** Finds which documents hold some words, over titles and bodies. */
export const searchDrive: Tool<z.infer<typeof input>> = {
  name: 'search_drive',
  description:
    'Searches the member’s whole drive (documents and saved web pages) by words in titles and bodies. Returns up to 20 references with a snippet from the start of each. It says which documents match, not where: follow it with find on a reference to get line numbers. No hits usually means too many words; try fewer or a synonym.',
  input,
  effect: 'read',
  summary: () => 'Searching the drive',
  async run({ words, page }, { ports, principal }) {
    const hits = await ports.documents.search(principal, { text: words, page });
    return {
      outcome: 'done',
      summary:
        hits.length === 0
          ? 'Searched the drive and found nothing'
          : `Searched the drive and found ${hits.length}`,
      text:
        hits.length === 0
          ? 'No document holds all of those words. Try fewer words, or a different word for the same thing.'
          : hits
              .map(
                (hit) =>
                  `document:${hit.id}  ${hit.title}${hit.saved ? '  (saved web page)' : ''}\n    ${hit.snippet}`,
              )
              .join('\n'),
    };
  },
};
