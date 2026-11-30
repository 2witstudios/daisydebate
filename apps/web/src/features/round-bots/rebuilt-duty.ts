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

/** The index of the last line that matches, or -1: the web app's libraries predate `findLastIndex`. */
const lastLineWhere = (
  lines: readonly SaidLine[],
  matches: (line: SaidLine) => boolean,
): number =>
  lines.reduce((last, line, index) => (matches(line) ? index : last), -1);

/**
 * The duty a seat resumes when its claim starts over the stored segment
 * (INTX-20). In cross-examination the transcript says who is owed what: the
 * seat's own line after its peers' last means its question or answer stands,
 * so it waits and never says it again; a peer's line after the seat's own
 * last is owed an answer, so a restart never drops it. A restarted asker
 * does not press: its own last line may already have been the press. A
 * speech its seat had begun owes a continuation (BOTI-5); a segment with
 * nothing said yet starts as a fresh claim does.
 */
export const rebuiltSpeakerState = (
  rules: DutyRules,
  record: SegmentRecord,
): SpeakerState => {
  const fresh = initialSpeakerState(rules);
  if (!rules.crossEx)
    // A speech its seat had begun is continued, never begun again (BOTI-5).
    return rules.asks &&
      record.lines.some((line) => line.participantId === record.self)
      ? {
          ...fresh,
          duty: {
            status: 'owed',
            to: { kind: 'continuation' },
            attempts: 0,
            setbacks: 0,
            paused: false,
          },
        }
      : fresh;
  const ownAt = lastLineWhere(
    record.lines,
    (line) => line.participantId === record.self,
  );
  const peerAt = lastLineWhere(record.lines, (line) =>
    record.peers.includes(line.participantId),
  );
  const peer = record.lines[peerAt];
  if (peer !== undefined && peerAt > ownAt)
    return {
      ...fresh,
      duty: {
        status: 'owed',
        to: {
          kind: 'peer-turn',
          peer: peer.participantId,
          spokeUntilMs: peer.endedAtMs,
          // A stored line's words are already in the transcript.
          brief: false,
          // A restarted asker presses nothing (above): its last line may
          // already have been the press.
          onSilence: null,
        },
        attempts: 0,
        setbacks: 0,
        paused: false,
      },
    };
  if (ownAt < 0) return fresh;
  return {
    duty: { status: 'waiting', onSilence: null, yielded: null },
    answeredThroughMs: peer?.endedAtMs ?? null,
    midTurn: [],
  };
};
