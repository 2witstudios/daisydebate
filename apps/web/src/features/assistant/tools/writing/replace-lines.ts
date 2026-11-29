import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { replaceLines } from '../../../documents/document-lines';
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
  start: z.number().int().positive().describe('The first line to replace.'),
  end: z.number().int().positive().describe('The last line to replace.'),
  content: z
    .string()
    .max(200_000)
    .describe(
      `What takes their place; empty to delete the lines. ${CONTENT_DESCRIPTION}`,
    ),
  expectedTotalLines: z
    .number()
    .int()
    .nonnegative()
    .describe('The document’s total line count from your last read of it.'),
});
type Input = z.infer<typeof input>;

const edit = (value: Input): PlannedEdit => ({
  documentId: value.documentId,
  start: value.start,
  end: value.end,
  content: value.content,
  apply: (html) => replaceLines(html, value),
});

/** Replaces or deletes a range of a document's lines. */
export const replaceLinesTool: Tool<Input> = {
  name: 'replace_lines',
  description:
    'Replaces lines start to end of a document with new content, or deletes them when the content is empty. Read the lines first: a block spans several lines (its opening tag, its text, its closing tag), and you must replace whole blocks. Quote the total line count from your last read; if the document changed since, the edit is refused and you read again. If the member has the document open, they are shown the change to apply or discard, and the turn waits for them.',
  input,
  effect: 'write',
  summary: () => 'Editing a document',
  run: (value, context) =>
    saveEdit(edit(value), context, (title) => `Edited “${title}”`),
  edits: {
    target: (value) => value.documentId,
    propose: (value, context) => proposeEdit(edit(value), context),
  },
};
