import { z } from 'zod';
import { folderInput } from '../reading/shared';
import type { Tool } from '../tool';
import { driveRefusal } from './drive-refusals';

const input = z.strictObject({
  name: z.string().trim().min(1).max(120).describe('The folder’s name.'),
  parentId: folderInput,
});

/** A new folder in the member's drive. */
export const createFolder: Tool<z.infer<typeof input>> = {
  name: 'create_folder',
  description:
    'Creates a folder in the member’s drive, at the top or inside another folder. Use it to keep a topic’s documents and saved pages together.',
  input,
  effect: 'write',
  summary: ({ name }) => `Creating the folder “${name}”`,
  async run({ name, parentId }, { ports, principal }) {
    try {
      const folder = await ports.documents.createFolder(principal, {
        parentFolderId: parentId,
        name,
      });
      return {
        outcome: 'done',
        summary: `Created the folder “${name}”`,
        text: `Created folder ${folder.id}, “${name}”.`,
        changed: { change: 'created', documentId: null },
      };
    } catch (error) {
      return driveRefusal(error);
    }
  },
};
