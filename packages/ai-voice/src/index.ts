/**
 * The AI debate voice layer: an OpenRouter adapter for chat, speech (TTS)
 * and transcription (STT), the prompts that make the AI a debater and a
 * judge, the round analysis prompt, CX turn-taking, and the pure helpers that fit a speech to its slot.
 */
export {
  createOpenRouter,
  isDefiniteProviderFailure,
  isTransientProviderFailure,
  isUnhealableProviderRefusal,
  type ChatMessage,
  type OpenRouter,
  type ToolChatMessage,
  type ToolDefinition,
} from './openrouter';
export type { ToolCall } from './completion-stream';
export { aiJudgeFor, type AiJudge } from './ai-judge';
export { parseRoundAnalysis, roundAnalysisMessages } from './round-analysis';
export {
  transcriptLines,
  type TranscriptEvidenceInput,
} from './transcript-evidence';
export {
  isPass,
  roundDebaterMessages,
  type CrossExTurn,
} from './round-debater';
export { roundSpeakerMessages } from './round-speaker';
export { createTurnTaking, turnTakingSettings } from './turn-taking';

export { caseMapAnswer } from './judge';
export { caseMapWireSchema, judgeContractVersion } from './judge-contract';
export { createPhraseStream } from './speech';
