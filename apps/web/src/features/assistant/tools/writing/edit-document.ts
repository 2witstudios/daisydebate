import { isAppError } from '@daisy/errors';
import type { StoredDocument } from '../../../documents/document-operations';
import { conflictRevision } from '../../../documents/document-operations';
import type { LineEdit } from '../../../documents/document-lines';
import { proposalOf } from '../../../documents/document-proposal';
import { normalizeDocumentHtml } from '../../../documents/normalize-html';
import {
  refused,
  type ProposedChange,
  type ToolContext,
  type ToolRefused,
  type ToolResult,
} from '../tool';

/**
 * How the model is told to write a document's content. It is the document's
 * own block set (ADR 0054); anything else is dropped when the document is
 * stored, so saying it here saves a wasted edit.
 */
export const CONTENT_DESCRIPTION =
  'The content as HTML blocks: <h1> to <h3>, <p>, <ul> or <ol> of <li><p>…</p></li>, <blockquote><p>…</p></blockquote>, <hr>. Inside a block: <strong>, <em>, <s>, <br>. No links, tables, images, classes or styles: they are removed. Plain text with no tags is not accepted.';

/** A change to lines `start..end` of a document; `end = start - 1` inserts before `start`. */
export type PlannedEdit = {
  readonly documentId: string;
  readonly start: number;
  readonly end: number;
  readonly content: string;
  /** Applies the change to the stored text. */
  readonly apply: (html: string) => LineEdit;
};

type Planned =
  | {
      readonly ok: true;
      readonly document: StoredDocument;
      readonly html: string;
      readonly totalLines: number;
    }
  | { readonly ok: false; readonly refusal: ToolRefused };

/** Reads the document and applies the edit in memory, refusing what cannot be stored. */
async function plan(edit: PlannedEdit, context: ToolContext): Promise<Planned> {
  const no = (refusal: ToolRefused): Planned => ({ ok: false, refusal });
  const [document] = await context.ports.documents.readDocuments(
    context.principal,
    { ids: [edit.documentId] },
  );
  if (!document)
    return no(
      refused('not-found', 'There is no such document in the member’s drive.'),
    );
  if (document.source)
    return no(
      refused(
        'read-only',
        `“${document.title}” is a saved web page, which is never edited. Copy from it and paste into a document instead.`,
      ),
    );
  const applied = edit.apply(document.html);
  if (!applied.ok)
    return no(
      applied.reason === 'stale'
        ? refused(
            'stale',
            `“${document.title}” has changed: it now has ${applied.totalLines} lines. Read it again before editing.`,
          )
        : refused(
            'range',
            `Those lines are not there. “${document.title}” has ${applied.totalLines} lines.`,
          ),
    );
  const stored = normalizeDocumentHtml(applied.html);
  if (!stored.ok)
    return no(
      stored.reason === 'too-large'
        ? refused(
            'too-large',
            'That would make the document larger than a document may be (200,000 bytes). Put it in a new document.',
          )
        : refused(
            'invalid',
            `The content is not valid. ${CONTENT_DESCRIPTION}`,
          ),
    );
  return {
    ok: true,
    document,
    html: applied.html,
    totalLines: applied.totalLines,
  };
}

/** Saves a line edit against the revision it was planned on. */
export async function saveEdit(
  edit: PlannedEdit,
  context: ToolContext,
  summary: (title: string) => string,
): Promise<ToolResult> {
  const planned = await plan(edit, context);
  if (!planned.ok) return planned.refusal;
  const { document } = planned;
  try {
    const { revision } = await context.ports.documents.saveDocument(
      context.principal,
      {
        id: document.id,
        html: planned.html,
        expectedRevision: document.revision,
      },
    );
    return {
      outcome: 'done',
      summary: summary(document.title),
      text: `Saved “${document.title}” (document:${document.id}). It now has ${planned.totalLines} lines, revision ${revision}.`,
      changed: { change: 'saved', documentId: document.id },
    };
  } catch (error) {
    if (conflictRevision(error) !== null)
      return refused(
        'stale',
        `“${document.title}” was changed by someone else just now. Read it again before editing.`,
      );
    if (isAppError(error) && error.code === 'NOT_FOUND')
      return refused('not-found', 'The document was deleted.');
    throw error;
  }
}

/** The same edit as a proposal for a document the member has open. */
export async function proposeEdit(
  edit: PlannedEdit,
  context: ToolContext,
): Promise<ProposedChange | ToolRefused> {
  const planned = await plan(edit, context);
  if (!planned.ok) return planned.refusal;
  return {
    outcome: 'proposed',
    documentId: planned.document.id,
    title: planned.document.title,
    proposal: proposalOf(planned.document.html, edit),
  };
}
