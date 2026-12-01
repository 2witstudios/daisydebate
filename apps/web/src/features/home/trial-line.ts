import type { AgeBand } from '@daisy/protocol/ladder';
import type { TrialStanding } from '@daisy/db/stores/billing';

/** The kinds of the free trial a free account may try (ADR 0941 §5). */
export type TrialKind = keyof TrialStanding;

/**
 * Home's one line on the free trial and Premium (LAUNCH-14): what of the
 * trial is left, that it is spent, or that the member has Premium. `none`
 * says nothing: a Youth account or one with no adult age record, a failed
 * read, or a trial that cannot be named (ADR 0933 §5: never on a guess).
 */
export type HomeTrialLine =
  | { readonly kind: 'none' }
  | { readonly kind: 'premium' }
  | { readonly kind: 'trial'; readonly left: readonly TrialKind[] }
  | { readonly kind: 'spent' };

const kinds: readonly TrialKind[] = ['casualJudge', 'roundAnalysis'];

/** The line from the member's own trial standing and age band; pure. */
export function homeTrialLine(
  standing: TrialStanding | null,
  ageBand: AgeBand | null,
): HomeTrialLine {
  if (standing === null || ageBand !== 'adult') return { kind: 'none' };
  if (kinds.every((kind) => standing[kind] === 'included'))
    return { kind: 'premium' };
  const left = kinds.filter((kind) => standing[kind] === 'trial');
  if (left.length > 0) return { kind: 'trial', left };
  if (kinds.every((kind) => standing[kind] === 'used'))
    return { kind: 'spent' };
  return { kind: 'none' };
}
