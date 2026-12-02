import { z } from 'zod';
import { findLines } from '../../resources/numbered';
import { readResource } from '../../resources/read-resource';
import type { Tool } from '../tool';
import {
  heading,
  notARef,
  notFound,
  parseRef,
  refInput,
  shown,
} from './shared';

const input = z.strictObject({
  ref: refInput,
  text: z
    .string()
    .min(1)
    .max(200)
    .describe(
      'The exact words to look for. Not a pattern: every character is literal.',
    ),
  wholeWord: z
    .boolean()
    .describe('True to match only where the text stands as a whole word.'),
});

/** Where some words sit inside one resource, by line number. */
export const find: Tool<z.infer<typeof input>> = {
  name: 'find',
  description:
    'Finds where words appear inside one document, saved page, fetched page or Round transcript. Returns up to 50 matching lines with their line numbers and one line of context each side, so you can then read or copy just that range. Use it before reading anything long.',
  input,
  effect: 'read',
  summary: () => 'Looking for a passage',
  async run({ ref, text, wholeWord }, context) {
    const parsed = parseRef(ref);
    if (!parsed) return notARef;
    const resource = await readResource(parsed, context);
    if (!resource) return notFound;
    const { matches, total } = findLines(resource.lines, {
      text,
      wholeWord,
      visible: resource.visible,
    });
    const around = (line: number) =>
      [line - 1, line, line + 1]
        .filter((n) => n >= 1 && n <= resource.lines.length)
        .map((n) => `${n}→${resource.lines[n - 1]!}`)
        .join('\n');
    return {
      outcome: 'done',
      summary:
        total === 0
          ? `Looked in “${resource.title}” and found nothing`
          : `Found ${total} ${total === 1 ? 'place' : 'places'} in “${resource.title}”`,
      text:
        total === 0
          ? `${heading(resource)}. Those words do not appear in it.`
          : [
              `${heading(resource)}. ${total} matching ${total === 1 ? 'line' : 'lines'}${total > matches.length ? `, the first ${matches.length} shown` : ''}:`,
              shown(
                resource,
                matches.map((match) => around(match.line)).join('\n--\n'),
              ),
              ...resource.notes,
            ].join('\n'),
    };
  },
};
