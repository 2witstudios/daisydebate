/**
 * What a bot seat reads of its speech's interjections on each poll (BOTI-1):
 * the stored Round, never the seat's own memory, so every press is decided
 * from what the database says. Instants are database milliseconds.
 */
export type FloorView = {
  /** The Round's version, which a press is sent against. */
  readonly version: number;
  /** The database clock when the read began. */
  readonly nowMs: number;
  /** The speech: its scheduled length and when it is due, airtime given back included. */
  readonly segment: {
    readonly durationMs: number;
    readonly dueAtMs: number;
  };
  /** The checkpoint's interjection: nobody asking, offers standing, or a point held. */
  readonly interjection:
    | { readonly phase: 'none' }
    | {
        readonly phase: 'requested';
        readonly requests: readonly Offer[];
      }
    | {
        readonly phase: 'speaking';
        readonly holderParticipantId: string;
        readonly grantedAtMs: number;
        /**
         * Whether the holder holds a point of information. A bench question
         * or a raised hand also holds the floor, so nobody offers meanwhile,
         * but it is no point: the speaker never yields to it or replies.
         */
        readonly point: boolean;
      };
  /** Seats that may not offer again yet, and until when. */
  readonly cooldowns: readonly {
    readonly participantId: string;
    readonly untilMs: number;
  }[];
  /** This seat's own interjection commands in the segment, by type and instant. */
  readonly commands: readonly {
    readonly type: string;
    readonly atMs: number;
  }[];
  /**
   * Who held the floor beside the speech's owner in the segment: each
   * granted point's holder, from its grant to its end (open while held).
   */
  readonly points: readonly {
    readonly participantId: string;
    readonly startedAtMs: number;
    readonly endedAtMs: number | null;
  }[];
};

/** One standing offer of a point. */
export type Offer = {
  readonly participantId: string;
  readonly requestedAtMs: number;
};

/** What changed between two reads, as the seat's duty hears it. */
type FloorEvent =
  | { readonly type: 'offered'; readonly offer: Offer }
  | {
      readonly type: 'granted';
      readonly holderParticipantId: string;
      readonly grantedAtMs: number;
    }
  | { readonly type: 'point-ended'; readonly holderParticipantId: string }
  /** An offer sat down with no grant: a lapse, a decline or a withdrawal. */
  | { readonly type: 'lapsed'; readonly participantId: string };

const offersOf = (view: FloorView | null): readonly Offer[] =>
  view?.interjection.phase === 'requested' ? view.interjection.requests : [];
const holderOf = (view: FloorView | null): string | null =>
  view?.interjection.phase === 'speaking' && view.interjection.point
    ? view.interjection.holderParticipantId
    : null;

/** The changes from one read to the next, in the order they happened. */
export const floorEvents = (
  before: FloorView | null,
  after: FloorView,
): readonly FloorEvent[] => {
  const was = holderOf(before);
  const is = holderOf(after);
  const ended: FloorEvent[] =
    was !== null && was !== is
      ? [{ type: 'point-ended', holderParticipantId: was }]
      : [];
  const granted: FloorEvent[] =
    is !== null && is !== was && after.interjection.phase === 'speaking'
      ? [
          {
            type: 'granted',
            holderParticipantId: is,
            grantedAtMs: after.interjection.grantedAtMs,
          },
        ]
      : [];
  const standing = offersOf(after);
  const lapsed: FloorEvent[] = offersOf(before)
    .filter(
      (offer) =>
        offer.participantId !== is &&
        !standing.some((one) => one.participantId === offer.participantId),
    )
    .map((offer) => ({ type: 'lapsed', participantId: offer.participantId }));
  const offered: FloorEvent[] = standing
    .filter(
      (offer) =>
        !offersOf(before).some(
          (one) =>
            one.participantId === offer.participantId &&
            one.requestedAtMs === offer.requestedAtMs,
        ),
    )
    .map((offer) => ({ type: 'offered', offer }));
  return [...ended, ...lapsed, ...granted, ...offered];
};

/** The standing offers in their one total order: database time, then seat. */
export const orderedOffers = (
  view: FloorView,
  seatRank: (participantId: string) => number,
): readonly Offer[] =>
  [...offersOf(view)].sort(
    (a, b) =>
      a.requestedAtMs - b.requestedAtMs ||
      seatRank(a.participantId) - seatRank(b.participantId),
  );
