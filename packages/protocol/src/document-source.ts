import { z } from 'zod';

/** The longest value each fact about a saved page's source holds. */
export const documentSourceLimits = {
  url: 2048,
  site: 253,
  author: 200,
} as const;

/**
 * Where a saved page came from (ADR 0111 as amended): the address it was
 * fetched from, the site, and the author and publication date when the page
 * states them. A document that carries one is a capture of that page: its body
 * is what was fetched, and no save changes it. A citation line is built from
 * these facts and from nothing else.
 */
export const documentSourceSchema = z.strictObject({
  url: z.url({ protocol: /^https$/ }).max(documentSourceLimits.url),
  site: z.string().min(1).max(documentSourceLimits.site),
  author: z.string().min(1).max(documentSourceLimits.author).nullable(),
  /** The page's own publication date (YYYY-MM-DD), when it states one. */
  publishedOn: z.iso.date().nullable(),
  /** UTC ISO instant the page was fetched. */
  capturedAt: z.iso.datetime(),
});

export type DocumentSource = z.infer<typeof documentSourceSchema>;
