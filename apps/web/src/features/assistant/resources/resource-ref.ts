import { idSchema } from '@daisy/protocol/primitives';

/**
 * The one way the Assistant names something it can read: a document (a saved
 * page is one), a Round's transcript, or a page fetched in this conversation.
 * Every reading tool takes one, so a new kind of thing adds a reader here and
 * no tool.
 */
export type ResourceRef =
  | { readonly kind: 'document'; readonly id: string }
  | { readonly kind: 'transcript'; readonly roundId: string }
  | { readonly kind: 'fetched'; readonly id: string };

export const refText = (ref: ResourceRef): string =>
  ref.kind === 'transcript'
    ? `transcript:${ref.roundId}`
    : `${ref.kind}:${ref.id}`;

/** A reference as the model writes it, or null when it is not one. */
export function parseRef(text: string): ResourceRef | null {
  const at = text.indexOf(':');
  const [kind, id] = [text.slice(0, at), text.slice(at + 1)];
  if (!idSchema.safeParse(id).success) return null;
  if (kind === 'document' || kind === 'fetched') return { kind, id };
  return kind === 'transcript' ? { kind, roundId: id } : null;
}

export const REF_DESCRIPTION =
  'A reference: document:<id>, transcript:<roundId> or fetched:<id>, exactly as a tool gave it.';
