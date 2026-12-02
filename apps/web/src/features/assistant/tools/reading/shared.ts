import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { untrusted } from '../../prompt/untrusted';
import type { ReadResource } from '../../resources/read-resource';
import { parseRef, REF_DESCRIPTION } from '../../resources/resource-ref';
import { refused } from '../tool';

export const refInput = z.string().max(80).describe(REF_DESCRIPTION);
export const lineInput = (what: string) =>
  z.number().int().positive().describe(what);
export const folderInput = idSchema
  .nullable()
  .describe('A folder id from list_drive, or null for the top of the drive.');

export const notARef = refused(
  'invalid',
  'That is not a reference. Use one exactly as a tool gave it, such as document:<id>.',
);
export const notFound = refused(
  'not-found',
  'There is nothing there that you can read. Check the reference with list_drive or search_drive.',
);

export { parseRef };

/** A resource's lines as the model is shown them: fenced when the member did not write them. */
export const shown = (resource: ReadResource, body: string): string =>
  resource.outside ? untrusted(resource.what, body) : body;

/** The one-line heading every read of a resource opens with. */
export const heading = (resource: ReadResource): string =>
  [
    `“${resource.title}” (${resource.ref}), ${resource.what}`,
    resource.revision === null ? null : `revision ${resource.revision}`,
    `${resource.lines.length} lines`,
    resource.source
      ? `from ${resource.source.site}${resource.source.publishedOn ? `, published ${resource.source.publishedOn}` : ''}`
      : null,
  ]
    .filter(Boolean)
    .join(', ');
