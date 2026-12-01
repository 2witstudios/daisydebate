import { z } from 'zod';
import { idSchema } from './primitives';

/**
 * The Assistant's turn contract, version 1: what a browser sends to start a
 * turn and every event the server streams back. It is the only thing the
 * server and the panel share, so either side can change without the other
 * as long as this holds.
 */

/** Where a conversation is opened. A member has one conversation per place. */
export const assistantPlaceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('prep') }),
  z.strictObject({ kind: z.literal('round'), roundId: idSchema }),
]);
export type AssistantPlace = z.infer<typeof assistantPlaceSchema>;

export const assistantLimits = {
  /** The longest message a member sends. */
  message: 8_000,
  /** The most documents a member can have open, which a turn may name. */
  openDocuments: 16,
  /** The most pending actions one turn leaves. */
  pendingActions: 8,
} as const;

/**
 * What the member decided about a pending action. `stale` is a proposal the
 * browser could not apply because the document's lines had changed.
 */
export const assistantDecisions = ['accepted', 'declined', 'stale'] as const;
export type AssistantDecision = (typeof assistantDecisions)[number];

/**
 * How a turn starts: a message, the member's decisions on the actions the
 * last turn left pending, or a reset that forgets the conversation. A message
 * sent while actions are pending declines them.
 */
export const assistantTurnInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('message'),
    text: z.string().trim().min(1).max(assistantLimits.message),
    /**
     * The documents open in the member's editor. An edit to one of them is
     * proposed rather than saved, since the editor holds text of its own.
     */
    openDocumentIds: z.array(idSchema).max(assistantLimits.openDocuments),
  }),
  z.strictObject({
    kind: z.literal('decisions'),
    decisions: z
      .array(
        z.strictObject({
          actionId: idSchema,
          decision: z.enum(assistantDecisions),
        }),
      )
      .min(1)
      .max(assistantLimits.pendingActions),
    openDocumentIds: z.array(idSchema).max(assistantLimits.openDocuments),
  }),
  z.strictObject({ kind: z.literal('reset') }),
]);
export type AssistantTurnInput = z.infer<typeof assistantTurnInputSchema>;

export const assistantTurnRequestSchema = z.strictObject({
  v: z.literal(1),
  place: assistantPlaceSchema,
  input: assistantTurnInputSchema,
});
export type AssistantTurnRequest = z.infer<typeof assistantTurnRequestSchema>;

/**
 * Why a tool refused. A refusal is a result the model reads and can correct,
 * never an error: the words are closed so the panel can show each plainly.
 */
export const assistantRefusals = [
  'not-found',
  'stale',
  'range',
  'too-large',
  'limit',
  'read-only',
  'not-saved',
  'url-not-seen',
  'budget',
  'held',
  'invalid',
  'unavailable',
] as const;
export type AssistantRefusal = (typeof assistantRefusals)[number];

/** How a turn ended. */
export const assistantTurnEnds = [
  'answered',
  'awaiting-member',
  'budget',
  'cancelled',
  'failed',
] as const;
export type AssistantTurnEnd = (typeof assistantTurnEnds)[number];

/** What a tool did to the member's drive, so the panel can refresh what it shows. */
export const assistantDriveChanges = [
  'created',
  'saved',
  'renamed',
  'moved',
  'deleted',
] as const;

/**
 * A change to an open document, as stored lines: the lines that go, the lines
 * that come and the line just before them. The browser applies it to the
 * editor's own text, or reports it stale.
 */
export const assistantProposalSchema = z.strictObject({
  start: z.number().int().positive(),
  removed: z.array(z.string()),
  added: z.array(z.string()),
  before: z.string().nullable(),
});

/** One line-oriented activity of a tool, as the panel shows it. */
const activityFields = {
  callId: z.string().min(1).max(200),
  tool: z.string().min(1).max(64),
  /** One line for the member: what the tool is doing, never its content. */
  summary: z.string().max(240),
};

export const assistantProposalActionSchema = z.strictObject({
  kind: z.literal('proposal'),
  actionId: idSchema,
  documentId: idSchema,
  title: z.string(),
  proposal: assistantProposalSchema,
});
export const assistantConfirmationActionSchema = z.strictObject({
  kind: z.literal('confirmation'),
  actionId: idSchema,
  /** What will happen if the member confirms, in one line. */
  summary: z.string().max(240),
});
/** An action that ended a turn and waits for the member. */
export const assistantPendingActionSchema = z.discriminatedUnion('kind', [
  assistantProposalActionSchema,
  assistantConfirmationActionSchema,
]);
export type AssistantPendingAction = z.infer<
  typeof assistantPendingActionSchema
>;

const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.strictObject({ v: z.literal(1), type: z.literal(type), ...shape });

/**
 * One line of a turn's streamed response. No event carries token counts or
 * cost (ADR 0146: a read carries the decision, never the counts).
 */
export const assistantTurnEventSchema = z.discriminatedUnion('type', [
  event('turn-started', {}),
  /** The model is working and has nothing to show; keeps the stream alive. */
  event('waiting', {}),
  event('text', { text: z.string() }),
  event('tool-started', activityFields),
  event('tool-finished', {
    callId: activityFields.callId,
    /** The line for the member now the tool is done: what it did, never its content. */
    summary: activityFields.summary,
    outcome: z.enum(['done', 'refused', 'failed']),
    reason: z.enum(assistantRefusals).optional(),
  }),
  event('drive-changed', {
    change: z.enum(assistantDriveChanges),
    documentId: idSchema.nullable(),
  }),
  event('action', { action: assistantPendingActionSchema }),
  event('turn-ended', { reason: z.enum(assistantTurnEnds) }),
]);
export type AssistantTurnEvent = z.infer<typeof assistantTurnEventSchema>;

/**
 * One part of an answer, in the order it happened: words the Assistant wrote,
 * or one tool it used. Words written after a tool come after it.
 */
export const assistantPartSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string() }),
  z.strictObject({
    kind: z.literal('tool'),
    ...activityFields,
    outcome: z.enum(['done', 'refused', 'failed', 'pending']),
  }),
]);
export type AssistantPart = z.infer<typeof assistantPartSchema>;

/** One entry of a conversation as the panel shows it after a reload. */
export const assistantEntrySchema = z.discriminatedUnion('from', [
  z.strictObject({ from: z.literal('member'), text: z.string() }),
  z.strictObject({
    from: z.literal('assistant'),
    parts: z.array(assistantPartSchema),
  }),
]);
export type AssistantEntry = z.infer<typeof assistantEntrySchema>;

/** A place's conversation, read back: what was said and what still waits. */
export const assistantConversationSchema = z.strictObject({
  v: z.literal(1),
  entries: z.array(assistantEntrySchema),
  pending: z.array(assistantPendingActionSchema),
});
export type AssistantConversationView = z.infer<
  typeof assistantConversationSchema
>;
