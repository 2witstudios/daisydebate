import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { linesOf } from '../../../documents/document-lines';
import { folderInput } from '../reading/shared';
import { refused, type Tool } from '../tool';
import { driveRefusal } from '../writing/drive-refusals';

const input = z.strictObject({
  fetchedId: idSchema.describe(
    'The id from web_fetch: the part after "fetched:".',
  ),
  folderId: folderInput,
});

/** Keeps a fetched page in the member's drive as a saved page. */
export const savePage: Tool<z.infer<typeof input>> = {
  name: 'save_page',
  description:
    'Saves a fetched web page into the member’s drive as a saved page: its text as fetched, with its address, site, author, date and the time it was captured. A saved page is searchable with the member’s documents, is never edited, and is the only thing a quotation can be copied from. Saving the same address twice returns the copy already saved. Save what is worth citing, not everything you read.',
  input,
  effect: 'write',
  summary: () => 'Saving a web page',
  async run({ fetchedId, folderId }, { ports, principal, conversation }) {
    const page = conversation.fetched.find((one) => one.id === fetchedId);
    if (!page)
      return refused(
        'not-found',
        'That fetched page is no longer held (the last 3 are). Fetch it again, then save it.',
      );
    try {
      const { document, alreadySaved } = await ports.documents.savePage(
        principal,
        { folderId, title: page.title, html: page.html, source: page.source },
      );
      return {
        outcome: 'done',
        summary: alreadySaved
          ? `“${document.title}” was already saved`
          : `Saved “${document.title}”`,
        text: `${alreadySaved ? 'That address was already saved as' : 'Saved as'} “${document.title}” (document:${document.id}), ${linesOf(document.html).length} lines. Copy from that reference to quote it.`,
        remember: { forgetFetched: fetchedId },
        ...(alreadySaved
          ? {}
          : {
              changed: { change: 'created' as const, documentId: document.id },
            }),
      };
    } catch (error) {
      return driveRefusal(error);
    }
  },
};
