import { z } from 'zod';
import { linesOf } from '../../../documents/document-lines';
import { folderInput } from '../reading/shared';
import type { Tool } from '../tool';
import { driveRefusal } from './drive-refusals';
import { CONTENT_DESCRIPTION } from './edit-document';

const input = z.strictObject({
  title: z.string().trim().min(1).max(120).describe('The document’s title.'),
  folderId: folderInput,
  content: z
    .string()
    .max(200_000)
    .nullable()
    .describe(
      `What the document starts with, or null for an empty one. ${CONTENT_DESCRIPTION}`,
    ),
});

/** A new document in the member's drive, optionally with its first content. */
export const createDocument: Tool<z.infer<typeof input>> = {
  name: 'create_document',
  description:
    'Creates a new document in the member’s drive, with a title and optionally its whole first content. Use it for anything new (a case, a block file, notes) rather than writing into an unrelated document. If the title is taken in that folder, a number is added. It is saved at once.',
  input,
  effect: 'write',
  summary: ({ title }) => `Creating “${title}”`,
  async run({ title, folderId, content }, { ports, principal }) {
    try {
      const document = await ports.documents.createDocument(principal, {
        folderId,
        title,
        ...(content === null || content.trim() === '' ? {} : { html: content }),
      });
      return {
        outcome: 'done',
        summary: `Created “${document.title}”`,
        text: `Created “${document.title}” (document:${document.id}), ${linesOf(document.html).length} lines, revision ${document.revision}.`,
        changed: { change: 'created', documentId: document.id },
      };
    } catch (error) {
      return driveRefusal(error);
    }
  },
};
