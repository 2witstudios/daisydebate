/**
 * The capture worker's per-clip deadlines and the server windows derived from
 * them (CAP-E.1-r8). The worker, the capture admission rule and the transcript
 * cutoff all read these; nothing restates the numbers.
 */
/** The worker's fresh history read before transcribing a clip. */
export const CAPTURE_HISTORY_READ_MS = 500;
/** The speech-to-text call's own timeout. */
export const CAPTURE_STT_TIMEOUT_MS = 60_000;
/** Each signed worker call, an append included. */
export const CAPTURE_CALL_DEADLINE_MS = 3_000;
/**
 * How long after its audio a clip's append is admitted on a closed session:
 * history read, transcription, then two call deadlines. An ordinary lag only. A
 * clip delayed further, queued behind others or held through an outage, is
 * refused, and its stream seals partial.
 */
export const CAPTURE_STT_LAG_MS =
  CAPTURE_HISTORY_READ_MS +
  CAPTURE_STT_TIMEOUT_MS +
  2 * CAPTURE_CALL_DEADLINE_MS;
/**
 * How long a capture worker's lease on a session lasts unrenewed: a worker
 * that dies holds its sessions this long before another takes them over, and
 * the speech in between is the platform's loss (ADR 0973).
 */
export const CAPTURE_LEASE_MS = 15_000;
/** Captured text is admitted until this long after the final played end; it covers the lag. */
export const TRANSCRIPT_ADMISSION_WINDOW_MS = 120_000;
/**
 * How far a stream's required coverage may move to its captured frames
 * (DEC-218, DEC-220). A human's microphone cannot publish before the grant
 * opens: about 2 s was measured to the first frame, so it joins within twice
 * that. A bot window's opening, and any close, move only by relay or command
 * latency.
 */
export const CAPTURE_COVERAGE_TOLERANCE = {
  joinMs: 4_000,
  relayMs: 1_000,
} as const;
