import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import type { Tool } from '../tool';
import { driveRefusal } from './drive-refusals';

const input = z.strictObject({
  kind: z.enum(['document', 'folder']).describe('What is being renamed.'),
  id: idSchema.describe('Its id.'),
  title: z.string().trim().min(1).max(120).describe('The new name.'),
});

/** Renames a document, a saved page or a folder. */
export const rename: Tool<z.infer<typeof input>> = {
  name: 'rename',
  description:
    'Renames a document, a saved web page or a folder in the member’s drive. It changes only the name, never the content.',
  input,
  effect: 'write',
  summary: ({ title }) => `Renaming to “${title}”`,
  async run({ kind, id, title }, { ports, principal }) {
    try {
      if (kind === 'folder')
        await ports.documents.renameFolder(principal, { id, name: title });
      else await ports.documents.renameDocument(principal, { id, title });
      return {
        outcome: 'done',
        summary: `Renamed to “${title}”`,
        text: `Renamed to “${title}”.`,
        changed: {
          change: 'renamed',
          documentId: kind === 'document' ? id : null,
        },
      };
    } catch (error) {
      return driveRefusal(error);
    }
  },
};
