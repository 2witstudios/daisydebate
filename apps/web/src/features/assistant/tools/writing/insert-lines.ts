import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { insertLines } from '../../../documents/document-lines';
import type { Tool } from '../tool';
import {
  CONTENT_DESCRIPTION,
  proposeEdit,
  saveEdit,
  type PlannedEdit,
} from './edit-document';

const input = z.strictObject({
  documentId: idSchema.describe(
    'The document’s id: the part after "document:".',
  ),
  afterLine: z
    .number()
    .int()
    .nonnegative()
    .describe(
      'The line the content goes after: 0 for the top, the total line count for the end. It must be the last line of a block.',
    ),
  content: z.string().min(1).max(200_000).describe(CONTENT_DESCRIPTION),
  expectedTotalLines: z
    .number()
    .int()
    .nonnegative()
    .describe('The document’s total line count from your last read of it.'),
});
type Input = z.infer<typeof input>;

const edit = (value: Input): PlannedEdit => ({
  documentId: value.documentId,
  start: value.afterLine + 1,
  end: value.afterLine,
  content: value.content,
  apply: (html) => insertLines(html, value),
});

/** Adds content to a document without removing anything. */
export const insertLinesTool: Tool<Input> = {
  name: 'insert_lines',
  description:
    'Inserts new content into a document after a given line, removing nothing. Use afterLine 0 for the top and the total line count to append. Quote the total line count from your last read. If the member has the document open, they are shown the change to apply or discard.',
  input,
  effect: 'write',
  summary: () => 'Adding to a document',
  run: (value, context) =>
    saveEdit(edit(value), context, (title) => `Added to “${title}”`),
  edits: {
    target: (value) => value.documentId,
    propose: (value, context) => proposeEdit(edit(value), context),
  },
};
