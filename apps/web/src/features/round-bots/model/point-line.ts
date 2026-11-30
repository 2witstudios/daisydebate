/**
 * The one sentence a point of information gives a bot to say (BOTI-3,
 * BOTI-4): an opponent's question, or a speaker's reply to the point it
 * took. Its content is the model's; its length is the rule's, enforced by
 * the prompt and trimmed to one sentence at the edge.
 */
export type PointLine =
  | { readonly kind: 'point-question' }
  | { readonly kind: 'point-reply'; readonly holder: string };

/** The most words each line may hold. */
export const pointLineWords: Readonly<Record<PointLine['kind'], number>> = {
  'point-question': 15,
  'point-reply': 20,
};

/** The fixed line a bot speaker says when its reply is not ready in time. */
export const THANKS = 'Thank you.';

/**
 * The first sentence of `text`, at most `maxWords` words; a sentence cut
 * short ends with a full stop (a question keeps its mark). Null when there
 * is nothing to say.
 */
export const oneSentence = (text: string, maxWords: number): string | null => {
  const sentence =
    text
      .trim()
      .match(/^[^.!?]*[.!?]?/u)?.[0]
      ?.trim() ?? '';
  const words = sentence.split(/\s+/u).filter((word) => word.length > 0);
  if (words.length === 0) return null;
  if (words.length <= maxWords) return words.join(' ');
  const kept = words
    .slice(0, maxWords)
    .join(' ')
    .replace(/[,;:\-–—]+$/u, '');
  return /[.!?]$/u.test(kept)
    ? kept
    : `${kept}${sentence.endsWith('?') ? '?' : '.'}`;
};
