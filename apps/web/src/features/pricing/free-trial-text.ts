import { freeTrial } from '@daisy/auth/authorization';

type Trial = Readonly<Record<keyof typeof freeTrial, number>>;

const countWords = ['no', 'one', 'two', 'three', 'four', 'five'];
const counted = (count: number, one: string, many: string) =>
  `${countWords[count] ?? String(count)} ${count === 1 ? one : many}`;

/** The kinds a page may name: a bot Round never is (ADR 0921). */
type NamedKind = 'casual_ai_judge' | 'round_analysis';

/** Each kind's one wording, singular with its article and plural (ADR 0941 §5). */
const nouns: Readonly<
  Record<
    NamedKind,
    { readonly a: string; readonly one: string; readonly many: string }
  >
> = {
  casual_ai_judge: {
    a: 'an',
    one: 'AI-judged casual Round',
    many: 'AI-judged casual Rounds',
  },
  round_analysis: { a: 'a', one: 'Round analysis', many: 'Round analyses' },
};

const namedKinds: readonly NamedKind[] = ['casual_ai_judge', 'round_analysis'];

const trialParts = (trial: Trial): readonly string[] =>
  namedKinds
    .filter((kind) => trial[kind] > 0)
    .map((kind) => counted(trial[kind], nouns[kind].one, nouns[kind].many));

/**
 * Kinds of the trial in running prose with no count (PYL-10), for a line
 * that says which are left: "an AI-judged casual Round and a Round analysis".
 */
export function freeTrialKindsText(kinds: readonly NamedKind[]): string {
  return namedKinds
    .filter((kind) => kinds.includes(kind))
    .map((kind) => `${nouns[kind].a} ${nouns[kind].one}`)
    .join(' and ');
}

/**
 * What a free account may try, in running prose, from the trial's one
 * configuration (DEC-515): "one AI-judged casual Round and one Round
 * analysis". A bot Round is never named, because bot debates are not offered
 * (ADR 0921). Null when the trial holds nothing a page may name, so the page
 * leaves the sentence out.
 */
export function freeTrialText(trial: Trial = freeTrial): string | null {
  const parts = trialParts(trial);
  return parts.length ? parts.join(' and ') : null;
}

/** /pricing's free line: "One AI-judged casual Round and one Round analysis, to try them". */
export function freeTrialLine(trial: Trial = freeTrial): string | null {
  const text = freeTrialText(trial);
  if (text === null) return null;
  const uses = trial.casual_ai_judge + trial.round_analysis;
  const tried = uses === 1 ? 'it' : 'them';
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}, to try ${tried}`;
}

/**
 * Who pays for an AI judge on a casual Round, for help and guide prose:
 * "on casual rounds, an account’s first is free and the rest are Premium".
 */
export function casualAiJudgeCostText(trial: Trial = freeTrial): string {
  const free = trial.casual_ai_judge;
  if (free < 1) return 'on casual rounds it is part of Premium';
  const first =
    free === 1
      ? 'an account’s first is'
      : `an account’s first ${countWords[free] ?? String(free)} are`;
  return `on casual rounds, ${first} free and the rest are part of Premium`;
}
