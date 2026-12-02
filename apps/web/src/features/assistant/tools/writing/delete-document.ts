import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { refused, type Tool } from '../tool';
import { driveRefusal } from './drive-refusals';

const input = z.strictObject({
  documentId: idSchema.describe(
    'The document’s id: the part after "document:".',
  ),
});

/** Deletes one document for good, and only once the member has confirmed. */
export const deleteDocument: Tool<z.infer<typeof input>> = {
  name: 'delete_document',
  description:
    'Permanently deletes one document or saved web page from the member’s drive. There is no trash. Calling it does not delete anything: the member is asked to confirm, and the turn waits for their answer. Only ask when the member has said they want it gone.',
  input,
  effect: 'destructive',
  summary: () => 'Asking to delete a document',
  async confirm({ documentId }, { ports, principal }) {
    const [document] = await ports.documents.readDocuments(principal, {
      ids: [documentId],
    });
    return document
      ? { summary: `Delete “${document.title}” for good` }
      : refused(
          'not-found',
          'There is no such document in the member’s drive.',
        );
  },
  async run({ documentId }, { ports, principal }) {
    try {
      await ports.documents.deleteDocument(principal, { id: documentId });
      return {
        outcome: 'done',
        summary: 'Deleted a document',
        text: 'The member confirmed and the document is deleted.',
        changed: { change: 'deleted', documentId },
      };
    } catch (error) {
      return driveRefusal(error);
    }
  },
};
