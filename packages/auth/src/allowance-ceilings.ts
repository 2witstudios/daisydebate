import type { UsageKind } from '@daisy/protocol/billing';

export type AllowanceCeilings = {
  /** Uses of each kind a free account has, ever: the free trial. */
  readonly freeTrial: Readonly<Record<UsageKind, number>>;
  readonly premiumPerDay: Readonly<Record<UsageKind, number>>;
};

/**
 * The free trial (DEC-515): one AI-judged casual Round and one Round analysis,
 * each once per account and neither tied to a bot Round. The bot Round's one
 * is spent only where `bot-debates` is released (ADR 0921). This is the one
 * number per kind; the pages that name the trial read it here, and an owner
 * overrule is a change to this line. Unlike the ceilings below it is public.
 */
export const freeTrial = {
  ai_round: 1,
  casual_ai_judge: 1,
  round_analysis: 1,
} as const satisfies Readonly<Record<UsageKind, number>>;

/**
 * The one trusted fair-use configuration (ADR 0146). Premium has no visible
 * quantity, only a per-UTC day ceiling set well above anyone debating for
 * real, so it stops scripts and abuse. Nothing outside the allowance decision
 * ever reads the Premium ceilings.
 */
export const allowanceCeilings = {
  freeTrial,
  premiumPerDay: { ai_round: 12, casual_ai_judge: 24, round_analysis: 24 },
} as const satisfies AllowanceCeilings;
