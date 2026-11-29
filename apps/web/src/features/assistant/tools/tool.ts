import type { z } from 'zod';
import type {
  AssistantPlace,
  AssistantRefusal,
} from '@daisy/protocol/assistant-turn';
import type { DocumentProposal } from '../../documents/document-proposal';
import type { Conversation, Remembered } from '../conversation/conversation';
import type { ToolPorts } from './ports';

/** What a tool changed in the member's drive, so the panel can refresh. */
export type DriveChange = {
  readonly change: 'created' | 'saved' | 'renamed' | 'moved' | 'deleted';
  readonly documentId: string | null;
};

export type ToolRefused = {
  readonly outcome: 'refused';
  readonly reason: AssistantRefusal;
  /** What the model reads: why, and what to do about it. */
  readonly text: string;
};

export type ToolDone = {
  readonly outcome: 'done';
  /** What the model reads. */
  readonly text: string;
  /** One line for the member, in the past tense, never content. */
  readonly summary: string;
  readonly remember?: Remembered;
  readonly changed?: DriveChange;
};

/** A tool's answer. A refusal is an answer the model can act on, never a throw. */
export type ToolResult = ToolDone | ToolRefused;

/** A write shown to the member instead of being saved. */
export type ProposedChange = {
  readonly outcome: 'proposed';
  readonly documentId: string;
  readonly title: string;
  readonly proposal: DocumentProposal;
};

export type ToolContext = {
  /** The member the Assistant acts as: every port call carries it. */
  readonly principal: { readonly userId: string; readonly actorId: string };
  readonly place: AssistantPlace;
  /** Read-only: a tool changes the conversation only through `remember`. */
  readonly conversation: Conversation;
  readonly ports: ToolPorts;
  /** UTC ISO instant, from the injected clock. */
  readonly now: string;
  readonly nextId: () => string;
  /** Aborts when the member cancels or the turn's deadline passes. */
  readonly signal: AbortSignal;
};

type ToolBase<I> = {
  readonly name: string;
  /** What the model is told the tool does and when to use it. */
  readonly description: string;
  readonly input: z.ZodType<I>;
  /** One line for the member while it runs, never content. */
  readonly summary: (input: I) => string;
  readonly run: (input: I, context: ToolContext) => Promise<ToolResult>;
};

/** What each effect asks of a tool beyond running, so the gate can decide. */
type ToolByEffect<I> =
  | { readonly effect: 'read' }
  | {
      readonly effect: 'write';
      /**
       * Present on a write to a document's body: the document it changes, and
       * the same change as a proposal for when that document is open.
       */
      readonly edits?: {
        readonly target: (input: I) => string;
        readonly propose: (
          input: I,
          context: ToolContext,
        ) => Promise<ProposedChange | ToolRefused>;
      };
    }
  | {
      readonly effect: 'destructive';
      /** What the member is asked to confirm before it runs. */
      readonly confirm: (
        input: I,
        context: ToolContext,
      ) => Promise<{ readonly summary: string } | ToolRefused>;
    }
  | {
      readonly effect: 'external';
      /** The address it requests, when it requests one. */
      readonly url?: (input: I) => string;
    };

/**
 * One tool: one file, one value. It declares its effect and wraps one feature
 * operation as the member. It knows nothing of the loop, the gate, the stream
 * or any other tool.
 */
export type Tool<I = never> = ToolBase<I> & ToolByEffect<I>;

/** A tool of any input, as the registry and the runner hold it. */
export type AnyTool = Tool<never>;

export const refused = (
  reason: AssistantRefusal,
  text: string,
): ToolRefused => ({
  outcome: 'refused',
  reason,
  text,
});
