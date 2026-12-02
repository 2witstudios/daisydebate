import type { DocumentSource } from '@daisy/protocol/document-source';
import { escapeHtml } from '../../../../lib/escape-html';

/**
 * The line that says where pasted lines came from, built from a saved page's
 * stored facts and from nothing else. No model writes a citation: it could
 * only be as right as its memory, and these facts were recorded at the fetch.
 */
export function citationLine(title: string, source: DocumentSource): string {
  const parts = [
    source.author,
    `“${title}”`,
    source.site,
    source.publishedOn,
    source.url,
    `accessed ${source.capturedAt.slice(0, 10)}`,
  ].filter((part): part is string => Boolean(part));
  return `<p><em>Source: ${escapeHtml(parts.join(', '))}</em></p>`;
}
