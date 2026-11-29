import type { DocumentSource } from '@daisy/protocol/document-source';

/** A new document's title until its owner renames it. */
const NEW_DOCUMENT_TITLE = 'Untitled';

export type MemberDocument = {
  readonly id: string;
  readonly title: string;
  /** The document as HTML, the stored source of truth (ADR 0054). */
  readonly html: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Present on a saved page, which is read and copied from, never edited. */
  readonly source?: DocumentSource;
  /** The current text was adopted from the server, so Undo must not leave it. */
  readonly textFromServer?: true;
};

/** "Untitled", then "Untitled 2", "Untitled 3"… for the first title not already taken. */
export function uniqueTitle(base: string, existing: readonly string[]): string {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

/** A plain document: a title and an empty page, with nothing pre-filled. */
export function createDocument(input: {
  readonly id: string;
  readonly now: string;
  readonly title?: string;
  readonly existingTitles: readonly string[];
}): MemberDocument {
  return {
    id: input.id,
    title: uniqueTitle(
      input.title?.trim() || NEW_DOCUMENT_TITLE,
      input.existingTitles,
    ),
    html: '<p></p>',
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function updateDocumentHtml(
  document: MemberDocument,
  html: string,
  now: string,
): MemberDocument {
  if (html === document.html) return document;
  const { textFromServer, ...rest } = document;
  return { ...(textFromServer ? rest : document), html, updatedAt: now };
}

/** Text a late commit put on the server, which the person did not type here. */
export function adoptServerText(
  document: MemberDocument,
  html: string,
  now: string,
): MemberDocument {
  if (html === document.html) return document;
  return { ...document, html, updatedAt: now, textFromServer: true };
}

export function renameDocument(
  document: MemberDocument,
  title: string,
  now: string,
): MemberDocument {
  const trimmed = title.trim();
  if (trimmed === '' || trimmed === document.title) return document;
  return { ...document, title: trimmed, updatedAt: now };
}
