/** A Round's facts as the Assistant tells them: sides and seats, never names. */
export type RoundFacts = {
  readonly resolution: string | null;
  readonly format: string;
  /** The member's own seat, or null when they hold none. */
  readonly seat: string | null;
  readonly speeches: readonly {
    readonly key: string;
    readonly label: string;
    /** The seat scheduled to speak, or null for a shared segment. */
    readonly speaker: string | null;
    readonly minutes: number;
    readonly state: 'upcoming' | 'live' | 'done';
  }[];
  /** In-round prep left per side, in whole seconds; empty when the format has none. */
  readonly prepLeft: readonly {
    readonly side: string;
    readonly seconds: number;
  }[];
};

/** One spoken line of a Round, labelled by speech and seat. */
export type TranscriptLine = {
  readonly speech: string;
  readonly speaker: string;
  readonly text: string;
  /** False while the line is still arriving. */
  readonly complete: boolean;
};

export type RoundTranscript = {
  readonly lines: readonly TranscriptLine[];
  /** Speeches whose capture is unfinished or has gaps, by speech key. */
  readonly partial: readonly string[];
};

/**
 * The Round a member is seated in, read through the round runtime's own
 * protected reads. Each answers null when the member may not read the Round,
 * exactly as the Round's own routes would refuse them.
 */
export type RoundReader = {
  readonly facts: (
    principal: { readonly userId: string; readonly actorId: string },
    roundId: string,
  ) => Promise<RoundFacts | null>;
  readonly transcript: (
    principal: { readonly userId: string; readonly actorId: string },
    roundId: string,
  ) => Promise<RoundTranscript | null>;
};
