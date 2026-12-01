/**
 * The shape of every served legal text, and the review marks beside it. It
 * imports nothing, so a client page that shows one agreement never bundles
 * the others' wording or the values they read.
 */

/**
 * A served sentence that needs a judgment the text cannot make: a lawyer's
 * (`counsel`) or a business fact only the owner holds (`owner`). It is never
 * served; `docs/legal/*.md` renders it beside the sentence as
 * `[COUNSEL: …]` or `[OWNER: …]`, and the counsel brief lists it.
 */
export type ReviewMark = {
  readonly who: 'counsel' | 'owner';
  /** Served verbatim, once, in the same section (documents.test.ts). */
  readonly sentence: string;
  readonly ask: string;
};

type LegalSection = {
  /** Anchor id, unique within the document. */
  readonly id: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly review?: readonly ReviewMark[];
};

export type LegalDocument = {
  readonly title: string;
  readonly version: string;
  readonly lede: string;
  readonly sections: readonly LegalSection[];
};

/** A sentence for counsel to judge, and the question. */
export const counsel = (sentence: string, ask: string): ReviewMark => ({
  who: 'counsel',
  sentence,
  ask,
});

/** A sentence that waits on a fact only the owner holds. */
export const owner = (sentence: string, ask: string): ReviewMark => ({
  who: 'owner',
  sentence,
  ask,
});
