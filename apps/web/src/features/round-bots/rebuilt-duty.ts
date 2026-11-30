import { initialSpeakerState, type DutyRules, type SpeakerState } from './duty';

/** One line said in the claim's segment, as stored: whose, and when it ended (database ms). */
export type SaidLine = {
  readonly participantId: string;
  readonly endedAtMs: number;
};

/** What the stored Round says this seat's segment holds when its claim starts. */
export type SegmentRecord = {
  /** The claim's own seat. */
  readonly self: string;
  /** The seats this seat answers in cross-examination. */
  readonly peers: readonly string[];
  /** The segment's lines, in transcript order. */
  readonly lines: readonly SaidLine[];
};

/** The duty a seat resumes when its claim starts over the stored segment. */
export const rebuiltSpeakerState = (
  rules: DutyRules,
  _record: SegmentRecord,
): SpeakerState => initialSpeakerState(rules);
