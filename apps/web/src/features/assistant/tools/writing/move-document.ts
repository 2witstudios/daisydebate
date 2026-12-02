import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { folderInput } from '../reading/shared';
import type { Tool } from '../tool';
import { driveRefusal } from './drive-refusals';

const input = z.strictObject({
  documentId: idSchema.describe(
    'The document’s id: the part after "document:".',
  ),
  folderId: folderInput,
});

/** Moves a document or saved page to another folder. */
export const moveDocument: Tool<z.infer<typeof input>> = {
  name: 'move_document',
  description:
    'Moves a document or saved web page into another folder of the member’s drive, or to the top. Its content and name do not change.',
  input,
  effect: 'write',
  summary: () => 'Moving a document',
  async run({ documentId, folderId }, { ports, principal }) {
    try {
      await ports.documents.moveDocument(principal, {
        id: documentId,
        folderId,
      });
      return {
        outcome: 'done',
        summary: 'Moved a document',
        text: `Moved document:${documentId}.`,
        changed: { change: 'moved', documentId },
      };
    } catch (error) {
      return driveRefusal(error);
    }
  },
};
