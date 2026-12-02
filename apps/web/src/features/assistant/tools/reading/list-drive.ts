import { z } from 'zod';
import { isAppError } from '@daisy/errors';
import { refused, type Tool } from '../tool';
import { folderInput, notFound } from './shared';

const input = z.strictObject({
  folderId: folderInput,
  after: z
    .strictObject({
      kind: z.enum(['folder', 'document']),
      label: z.string(),
      id: z.string(),
    })
    .nullable()
    .describe('The `next` value of the last page, or null for the first page.'),
});

/** One folder of the member's drive, a page at a time, never a body. */
export const listDrive: Tool<z.infer<typeof input>> = {
  name: 'list_drive',
  description:
    'Lists one folder of the member’s drive: its folders, documents and saved web pages, 100 a page, with no content. Use it to see what exists and to get references. To find something by its words, use search_drive instead.',
  input,
  effect: 'read',
  summary: () => 'Looking through the drive',
  async run({ folderId, after }, { ports, principal }) {
    try {
      const page = await ports.documents.listDrive(principal, {
        folderId,
        after,
      });
      const rows = page.entries.map((entry) =>
        entry.kind === 'folder'
          ? `folder ${entry.id}  ${entry.name}/`
          : `document:${entry.id}  ${entry.title}${entry.saved ? '  (saved web page)' : ''}`,
      );
      return {
        outcome: 'done',
        summary: 'Looked through the drive',
        text: [
          rows.length === 0 ? 'This folder is empty.' : rows.join('\n'),
          page.next ? `More follow. next: ${JSON.stringify(page.next)}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
      };
    } catch (error) {
      if (isAppError(error) && error.code === 'NOT_FOUND') return notFound;
      if (isAppError(error) && error.code === 'VALIDATION')
        return refused('invalid', 'That is not a folder id or a page cursor.');
      throw error;
    }
  },
};
