import type { DocumentSource } from '@daisy/protocol/document-source';
import { blockText } from '../../documents/document-edits';
import { linesOf } from '../../documents/document-lines';
import type { ToolContext } from '../tools/tool';
import { refText, type ResourceRef } from './resource-ref';

/** Something read as lines, with what a tool needs to know about it. */
export type ReadResource = {
  readonly ref: string;
  readonly title: string;
  readonly lines: readonly string[];
  /** A line's visible words: markup stripped for a document, the line itself otherwise. */
  readonly visible: (line: string) => string;
  /** What kind of thing it is, as the model is told. */
  readonly what: string;
  /** Text the member did not write: fenced when shown to the model. */
  readonly outside: boolean;
  /** A document's save revision. */
  readonly revision: number | null;
  /** A saved or fetched page's source. */
  readonly source: DocumentSource | null;
  /** Only a document its owner writes can be edited. */
  readonly writable: boolean;
  /** Only a stored document can be copied from. */
  readonly copyable: boolean;
  /** Things the reader must know: an unfinished speech, a cut page. */
  readonly notes: readonly string[];
};

/**
 * Reads one resource as lines, as the member. It answers null for anything
 * the member cannot read: another's document, a Round they hold no seat in,
 * a Round other than the one this conversation is opened in.
 */
export async function readResource(
  ref: ResourceRef,
  context: ToolContext,
): Promise<ReadResource | null> {
  switch (ref.kind) {
    case 'document': {
      const [document] = await context.ports.documents.readDocuments(
        context.principal,
        { ids: [ref.id] },
      );
      if (!document) return null;
      const saved = document.source !== undefined;
      return {
        ref: refText(ref),
        title: document.title,
        lines: linesOf(document.html),
        visible: blockText,
        what: saved ? 'a saved web page' : 'a document',
        outside: saved,
        revision: document.revision,
        source: document.source ?? null,
        writable: !saved,
        copyable: true,
        notes: [],
      };
    }
    case 'fetched': {
      const page = context.conversation.fetched.find(
        (one) => one.id === ref.id,
      );
      if (!page) return null;
      return {
        ref: refText(ref),
        title: page.title,
        lines: linesOf(page.html),
        visible: blockText,
        what: 'a fetched web page, not yet saved',
        outside: true,
        revision: null,
        source: page.source,
        writable: false,
        copyable: false,
        notes: ['Not saved. Save it with save_page before copying from it.'],
      };
    }
    case 'transcript': {
      if (
        context.place.kind !== 'round' ||
        context.place.roundId !== ref.roundId
      )
        return null;
      const transcript = await context.ports.round.transcript(
        context.principal,
        ref.roundId,
      );
      if (!transcript) return null;
      return {
        ref: refText(ref),
        title: 'Round transcript',
        lines: transcript.lines.map(
          (line) =>
            `[${line.speech}] ${line.speaker}: ${line.text}${line.complete ? '' : ' …(still speaking)'}`,
        ),
        visible: (line) => line,
        what: 'the transcript of this Round',
        outside: true,
        revision: null,
        source: null,
        writable: false,
        copyable: true,
        notes: transcript.partial.map(
          (speech) =>
            `Speech ${speech} is not fully captured: do not treat it as everything that was said.`,
        ),
      };
    }
  }
}
