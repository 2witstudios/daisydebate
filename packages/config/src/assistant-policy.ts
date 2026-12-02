import { z } from 'zod';
import { workerModel } from './bot-worker-policy';
import { optionalJsonConfig } from './json-config';
import { secret } from './secrets';

const positive = z.number().int().positive();

/** What one place's turns run on and how far one turn may go. */
const place = z.strictObject({
  model: workerModel,
  /** How hard the model thinks before answering; some models refuse 'none'. */
  reasoning: z.enum(['none', 'low', 'medium', 'high']),
  /** Model calls one turn may make. */
  maxSteps: positive.max(64),
  /** Tool calls one model answer may ask for. */
  maxCallsPerStep: positive.max(16),
  /** Web requests one turn may make; 0 where the place has no web tools. */
  externalCalls: z.number().int().min(0).max(32),
  /** How long one turn may run. */
  deadlineMs: positive.max(600_000),
  /** Output tokens one model call may write. */
  maxOutputTokens: positive.max(32_000),
  /** How much conversation the model is sent, in characters. */
  contextChars: positive.max(2_000_000),
});

const policy = z.strictObject({
  prep: place,
  round: place,
  /** How long a conversation left alone is kept. */
  conversationTtlSeconds: positive.max(604_800),
  /** Turns one member may start per day: an abuse ceiling, not an allowance. */
  turnsPerDay: positive.max(10_000),
});

export type AssistantPolicy = z.output<typeof policy>;
export type AssistantPlacePolicy = z.output<typeof place>;

export const assistantFields = {
  /** The Assistant answers if and only if this is set (and its release flag is open). */
  ASSISTANT_POLICY: optionalJsonConfig(policy),
  /**
   * Web search for the Assistant's research (Brave Search API). Optional:
   * without it the Assistant has no web research and fetches no pages.
   */
  BRAVE_SEARCH_API_KEY: secret(z.string().regex(/^\S+$/)).optional(),
};
