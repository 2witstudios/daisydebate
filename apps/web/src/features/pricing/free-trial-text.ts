import { freeTrial } from '@daisy/auth/authorization';

type Trial = Readonly<Record<keyof typeof freeTrial, number>>;

const countWords = ['no', 'one', 'two', 'three', 'four', 'five'];
const counted = (count: number, one: string, many: string) =>
  `${countWords[count] ?? String(count)} ${count === 1 ? one : many}`;

/**
 * What a free account may try, in running prose, from the trial's one
 * configuration (DEC-515): "one AI-judged casual Round and one Round
 * analysis". A bot Round is never named, because bot debates are not offered
 * (ADR 0921). Empty when the trial holds nothing a page may name.
 */
export function freeTrialText(trial: Trial = freeTrial): string {
  const parts = [
    ...(trial.casual_ai_judge > 0
      ? [
          counted(
            trial.casual_ai_judge,
            'AI-judged casual Round',
            'AI-judged casual Rounds',
          ),
        ]
      : []),
    ...(trial.round_analysis > 0
      ? [counted(trial.round_analysis, 'Round analysis', 'Round analyses')]
      : []),
  ];
  return parts.join(' and ');
}

/** The same, starting a sentence or a list item. */
export const freeTrialLine = (trial: Trial = freeTrial): string => {
  const text = freeTrialText(trial);
  return text.charAt(0).toUpperCase() + text.slice(1);
};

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
