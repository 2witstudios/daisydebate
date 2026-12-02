import { z } from 'zod';
import { numbered } from '../../resources/numbered';
import { readResource } from '../../resources/read-resource';
import { refused, type Tool } from '../tool';
import {
  heading,
  lineInput,
  notARef,
  notFound,
  parseRef,
  refInput,
  shown,
} from './shared';

const input = z.strictObject({
  ref: refInput,
  start: lineInput('The first line to read; 1 is the top.'),
  end: lineInput('The last line to read.')
    .nullable()
    .describe(
      'The last line to read, or null to read as far as one read allows.',
    ),
});

/** Numbered lines of one resource, a bounded range at a time. */
export const read: Tool<z.infer<typeof input>> = {
  name: 'read',
  description:
    'Reads numbered lines of a document, saved page, fetched page or Round transcript. One read returns at most 400 lines and says where it stopped. For a document it also gives the total line count, which every edit must quote. Read the range you need, not the whole thing: use find first on anything long.',
  input,
  effect: 'read',
  summary: () => 'Reading',
  async run({ ref, start, end }, context) {
    const parsed = parseRef(ref);
    if (!parsed) return notARef;
    const resource = await readResource(parsed, context);
    if (!resource) return notFound;
    const lines = numbered(resource.lines, start, end ?? undefined);
    if (!lines.ok)
      return refused(
        'range',
        `Those lines are not there. “${resource.title}” has ${lines.total} lines.`,
      );
    return {
      outcome: 'done',
      summary: `Read “${resource.title}”`,
      text: [
        `${heading(resource)}.${lines.total === 0 ? ' It is empty.' : ` Lines ${lines.start} to ${lines.end}:`}`,
        ...(lines.total === 0 ? [] : [shown(resource, lines.text)]),
        ...(lines.end < Math.min(end ?? lines.total, lines.total)
          ? [
              `Stopped at line ${lines.end} of ${lines.total}. Read from ${lines.end + 1} for more.`,
            ]
          : []),
        ...resource.notes,
      ].join('\n'),
    };
  },
};
