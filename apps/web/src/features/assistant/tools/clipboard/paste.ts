import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { escapeHtml } from '../../../../lib/escape-html';
import { insertLines } from '../../../documents/document-lines';
import type { Clip } from '../../conversation/conversation';
import { refused, type Tool, type ToolContext } from '../tool';
import {
  proposeEdit,
  saveEdit,
  type PlannedEdit,
} from '../writing/edit-document';
import { citationLine } from './citation-line';

const input = z.strictObject({
  clipId: idSchema.describe('The clip id that copy returned.'),
  documentId: idSchema.describe(
    'The document to paste into: the part after "document:".',
  ),
  afterLine: z
    .number()
    .int()
    .nonnegative()
    .describe(
      'The line the clip goes after: 0 for the top, the total line count for the end.',
    ),
  expectedTotalLines: z
    .number()
    .int()
    .nonnegative()
    .describe('The document’s total line count from your last read of it.'),
  cite: z
    .boolean()
    .describe(
      'True to add a source line under the pasted lines. It is built from the saved page’s recorded facts; a clip from anything else gets none.',
    ),
});
type Input = z.infer<typeof input>;

/**
 * A clip's lines as content a document holds. A saved page's lines are
 * already blocks; a transcript's are plain text, so each becomes a paragraph.
 */
const contentOf = (clip: Clip, cite: boolean): string =>
  [
    ...(clip.from.ref.startsWith('transcript:')
      ? clip.lines.map((line) => `<p>${escapeHtml(line)}</p>`)
      : clip.lines),
    ...(cite && clip.from.source
      ? [citationLine(clip.from.title, clip.from.source)]
      : []),
  ].join('\n');

const planned = (value: Input, context: ToolContext): PlannedEdit | null => {
  const clip = context.conversation.clips.find(
    (one) => one.id === value.clipId,
  );
  if (!clip) return null;
  const content = contentOf(clip, value.cite);
  return {
    documentId: value.documentId,
    start: value.afterLine + 1,
    end: value.afterLine,
    content,
    apply: (html) =>
      insertLines(html, {
        afterLine: value.afterLine,
        content,
        expectedTotalLines: value.expectedTotalLines,
      }),
  };
};

const gone = refused(
  'not-found',
  'That clip is no longer on the clipboard, which holds the last 8. Copy the lines again.',
);

/** Puts a clip's lines into a document, exactly as they were copied. */
export const paste: Tool<Input> = {
  name: 'paste',
  description:
    'Pastes a clip into a document after a given line. The lines land exactly as they were stored: nothing is retyped, so a quotation is the source’s own words. With cite, a source line built from the saved page’s recorded facts (author, title, site, date, address) is added under it; never write a citation yourself. If the member has the document open, they are shown the change to apply or discard.',
  input,
  effect: 'write',
  summary: () => 'Pasting a passage',
  async run(value, context) {
    const edit = planned(value, context);
    return edit
      ? saveEdit(edit, context, (title) => `Pasted into “${title}”`)
      : gone;
  },
  edits: {
    target: (value) => value.documentId,
    async propose(value, context) {
      const edit = planned(value, context);
      return edit ? proposeEdit(edit, context) : gone;
    },
  },
};
