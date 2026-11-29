import type {
  AssistantPendingAction,
  AssistantRefusal,
} from '@daisy/protocol/assistant-turn';
import type { DocumentSource } from '@daisy/protocol/document-source';

/** A tool the model asked for: its name and the input it wrote. */
export type ToolCall = {
  readonly id: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
};

/** How a tool call ended, as the conversation remembers it. */
export type CallOutcome = 'done' | 'refused' | 'failed' | 'pending';

/**
 * One message of a conversation. A tool message answers one call of the
 * assistant message before it; `summary` is the line the member saw.
 */
export type Message =
  | { readonly role: 'member'; readonly text: string }
  | {
      readonly role: 'assistant';
      readonly text: string;
      readonly calls: readonly ToolCall[];
    }
  | {
      readonly role: 'tool';
      readonly callId: string;
      readonly tool: string;
      readonly summary: string;
      readonly outcome: CallOutcome;
      readonly reason?: AssistantRefusal;
      /** What the model reads. Compaction may replace it with a stub. */
      readonly text: string;
    };

/** Lines copied from a resource, with where they came from. */
export type Clip = {
  readonly id: string;
  readonly lines: readonly string[];
  readonly from: {
    readonly ref: string;
    readonly title: string;
    /** Set when the lines came from a saved page: what a citation is built from. */
    readonly source: DocumentSource | null;
  };
};

/** A page fetched in this conversation and not yet saved. */
export type FetchedPage = {
  readonly id: string;
  readonly title: string;
  readonly html: string;
  readonly source: DocumentSource;
};

/**
 * An action that ended a turn and waits for the member, with what the server
 * needs to finish it: the call it answers, and for a confirmation the tool
 * to run if the member says yes.
 */
export type PendingAction = {
  readonly action: AssistantPendingAction;
  readonly callId: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
};

/**
 * Everything the Assistant remembers of one member in one place. It is one
 * value, saved whole after every step.
 */
export type Conversation = {
  readonly messages: readonly Message[];
  readonly clips: readonly Clip[];
  readonly fetched: readonly FetchedPage[];
  /** Addresses a search result or the member has named; the only ones fetched. */
  readonly seenUrls: readonly string[];
  readonly pending: readonly PendingAction[];
};

export const emptyConversation: Conversation = {
  messages: [],
  clips: [],
  fetched: [],
  seenUrls: [],
  pending: [],
};

/** The most the conversation keeps of each kind; the oldest goes first. */
export const conversationLimits = {
  clips: 8,
  fetched: 3,
  seenUrls: 200,
} as const;

/** What a tool asks the conversation to remember. */
export type Remembered = {
  readonly clip?: Clip;
  readonly fetched?: FetchedPage;
  readonly urls?: readonly string[];
  /** A fetched page that was saved and need not be held any longer. */
  readonly forgetFetched?: string;
};

const newest = <T>(items: readonly T[], most: number) =>
  items.slice(Math.max(0, items.length - most));

/** The conversation with what a tool asked it to remember, within its limits. */
export function remember(
  conversation: Conversation,
  memory: Remembered,
): Conversation {
  const fetched = memory.forgetFetched
    ? conversation.fetched.filter((page) => page.id !== memory.forgetFetched)
    : conversation.fetched;
  return {
    ...conversation,
    clips: memory.clip
      ? newest([...conversation.clips, memory.clip], conversationLimits.clips)
      : conversation.clips,
    fetched: memory.fetched
      ? newest([...fetched, memory.fetched], conversationLimits.fetched)
      : fetched,
    seenUrls: memory.urls
      ? newest(
          [...new Set([...conversation.seenUrls, ...memory.urls])],
          conversationLimits.seenUrls,
        )
      : conversation.seenUrls,
  };
}

/** Addresses written out in a member's message: they named them, so they may be fetched. */
export const urlsIn = (text: string): readonly string[] =>
  [...text.matchAll(/https:\/\/[^\s<>"')\]]+/g)].map((match) =>
    match[0].replace(/[.,;:!?]+$/, ''),
  );
