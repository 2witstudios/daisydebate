import type { AssistantRefusal } from '@daisy/protocol/assistant-turn';

/**
 * What a tool does to the world. Every tool declares exactly one, and this
 * module alone decides what each means: a tool never asks the member, checks
 * a budget or looks at what is open.
 */
export const toolEffects = [
  'read',
  'write',
  'destructive',
  'external',
] as const;
export type ToolEffect = (typeof toolEffects)[number];

/** What the gate knows about one call, gathered by the runner. */
export type GateInput = {
  readonly effect: ToolEffect;
  /** A write that can be shown as a proposal instead of being saved. */
  readonly proposable: boolean;
  /** The document a proposable write would change is open in the member's editor. */
  readonly targetOpen: boolean;
  /** The address an external call would request, when it requests one. */
  readonly url: string | null;
  readonly seenUrls: readonly string[];
  /** External calls this turn has already made, and how many it may make. */
  readonly externalUsed: number;
  readonly externalBudget: number;
};

export type GateDecision =
  | { readonly decision: 'run' }
  /** Show the change to the member; nothing is saved. */
  | { readonly decision: 'propose' }
  /** Ask the member first; nothing happens until they say yes. */
  | { readonly decision: 'confirm' }
  | { readonly decision: 'refuse'; readonly reason: AssistantRefusal };

/**
 * The one policy decision for a tool call (ADR: the Assistant).
 *
 * - A read runs.
 * - A write runs, unless it changes a document the member has open: the
 *   editor holds text of its own, so the change is proposed.
 * - A destructive call is never run on the model's word alone.
 * - An external call runs within the turn's budget, and requests only an
 *   address the conversation has already seen. Text planted in a page or a
 *   speech can ask the model for anything; it cannot make the server send the
 *   member's work to an address of its choosing.
 */
export function gate(input: GateInput): GateDecision {
  switch (input.effect) {
    case 'read':
      return { decision: 'run' };
    case 'write':
      return input.proposable && input.targetOpen
        ? { decision: 'propose' }
        : { decision: 'run' };
    case 'destructive':
      return { decision: 'confirm' };
    case 'external':
      if (input.externalUsed >= input.externalBudget)
        return { decision: 'refuse', reason: 'budget' };
      if (input.url !== null && !input.seenUrls.includes(input.url))
        return { decision: 'refuse', reason: 'url-not-seen' };
      return { decision: 'run' };
  }
}
