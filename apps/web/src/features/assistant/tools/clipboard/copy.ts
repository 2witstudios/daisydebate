import { z } from 'zod';
import { readResource } from '../../resources/read-resource';
import { READ_LIMITS } from '../../resources/numbered';
import {
  lineInput,
  notARef,
  notFound,
  parseRef,
  refInput,
} from '../reading/shared';
import { refused, type Tool } from '../tool';

const input = z.strictObject({
  ref: refInput,
  start: lineInput('The first line to copy.'),
  end: lineInput('The last line to copy.'),
});

/** Takes stored lines onto the conversation's clipboard, exactly as they are. */
export const copy: Tool<z.infer<typeof input>> = {
  name: 'copy',
  description:
    'Copies lines of a document, saved web page or Round transcript onto the clipboard, exactly as stored, and returns a clip id for paste. This is how a quotation moves: never retype a source’s words, copy them. Copy whole blocks (from an opening tag’s line to its closing tag’s line). A fetched page must be saved with save_page first, so everything quoted has a saved source. The clipboard holds 8 clips.',
  input,
  effect: 'read',
  summary: () => 'Copying a passage',
  async run({ ref, start, end }, context) {
    const parsed = parseRef(ref);
    if (!parsed) return notARef;
    const resource = await readResource(parsed, context);
    if (!resource) return notFound;
    if (!resource.copyable)
      return refused(
        'not-saved',
        'That page is not saved. Save it with save_page, then copy from the saved page’s reference.',
      );
    if (
      start > end ||
      end > resource.lines.length ||
      end - start + 1 > READ_LIMITS.lines
    )
      return refused(
        'range',
        `Those lines cannot be copied. “${resource.title}” has ${resource.lines.length} lines, and one clip holds at most ${READ_LIMITS.lines}.`,
      );
    const id = context.nextId();
    return {
      outcome: 'done',
      summary: `Copied from “${resource.title}”`,
      text: `Copied lines ${start} to ${end} of “${resource.title}” as clip ${id}.`,
      remember: {
        clip: {
          id,
          lines: resource.lines.slice(start - 1, end),
          from: {
            ref: resource.ref,
            title: resource.title,
            source: resource.source,
          },
        },
      },
    };
  },
};
