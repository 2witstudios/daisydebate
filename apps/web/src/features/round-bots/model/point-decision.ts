import type { Offer } from './floor-view';

/** A speech this long or longer takes two points; a shorter one takes one (DEC: plan Decisions). */
const LONG_SPEECH_MS = 7 * 60_000;
/** The least time between the end of one point the bot took and its taking the next. */
export const POINT_GAP_MS = 60_000;
/** A bot speaker answers this long before the earliest standing offer lapses, at the latest. */
export const DECIDE_BEFORE_LAPSE_MS = 1_000;

/** What a speaker's point policy says, as far as its answer reads it. */
export type PointPolicy = {
  readonly maxDurationMs: number;
  readonly protectedStartMs: number;
  readonly protectedEndMs: number;
  readonly requestLapseMs: number;
};

/** How many points a bot speaker takes in a speech of this scheduled length. */
export const pointQuota = (speechMs: number): number =>
  speechMs >= LONG_SPEECH_MS ? 2 : 1;

/** When an offer sits down by itself: its lapse, or the protected end if sooner. */
export const offerLapsesAtMs = (
  offer: Offer,
  policy: PointPolicy,
  dueAtMs: number,
): number =>
  Math.min(
    offer.requestedAtMs + policy.requestLapseMs,
    dueAtMs - policy.protectedEndMs,
  );

/**
 * When a bot speaker must answer the offers standing at the latest: one
 * second before the earliest lapses, so it never lets one lapse. It answers
 * sooner at the end of the sentence it is saying (BOTI-2). Null with nothing
 * standing.
 */
export const answerDueAtMs = (
  offers: readonly Offer[],
  policy: PointPolicy,
  dueAtMs: number,
): number | null =>
  offers.length === 0
    ? null
    : Math.min(
        ...offers.map((offer) => offerLapsesAtMs(offer, policy, dueAtMs)),
      ) - DECIDE_BEFORE_LAPSE_MS;

export type PointAnswer =
  | { readonly kind: 'accept'; readonly requesterParticipantId: string }
  | { readonly kind: 'decline' };

/**
 * A bot speaker's answer to the offers standing (BOTI-2), pure: it accepts
 * the earliest (the offers come in their one total order) while it has
 * taken fewer points than its quota this speech, a minute has passed since
 * the last one it took ended, and the unprotected time left holds a whole
 * point; otherwise it declines them all. Null with nothing to answer.
 */
export const pointAnswer = (input: {
  /** The standing offers in their one total order: database time, then seat. */
  readonly offers: readonly Offer[];
  readonly nowMs: number;
  readonly policy: PointPolicy;
  /** The speech's scheduled length and its due instant. */
  readonly speechMs: number;
  readonly dueAtMs: number;
  /** The points this speaker took this speech: each one's end, null while held. */
  readonly taken: readonly (number | null)[];
}): PointAnswer | null => {
  const [earliest] = input.offers;
  if (earliest === undefined) return null;
  const ends = input.taken.filter((end): end is number => end !== null);
  const rested =
    ends.length === input.taken.length &&
    input.nowMs - Math.max(-Infinity, ...ends) >= POINT_GAP_MS;
  const unprotectedLeftMs =
    input.dueAtMs - input.policy.protectedEndMs - input.nowMs;
  return input.taken.length < pointQuota(input.speechMs) &&
    rested &&
    unprotectedLeftMs >= input.policy.maxDurationMs
    ? { kind: 'accept', requesterParticipantId: earliest.participantId }
    : { kind: 'decline' };
};
