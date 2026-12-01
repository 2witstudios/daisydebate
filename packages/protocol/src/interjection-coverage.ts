import type { RoundRules } from './format';
import type { InterjectionKind, InterjectionPolicy } from './interjection';
import { benchOfSide, sameSeat, sideOfSeat, type SeatRef } from './seats';

type RulesSegment = RoundRules['segments'][number];

/** Whether a policy takes requests in this segment: its coverage, less its exclusions (INTJ-7). */
const covers = (policy: InterjectionPolicy, segment: RulesSegment): boolean => {
  if (policy.except.includes(segment.key)) return false;
  switch (policy.in) {
    case 'one-speaker-speeches':
      return segment.type === 'speech' && segment.speak.rights === 'one';
    case 'speeches':
      return segment.type === 'speech';
    case 'all-segments':
      return true;
  }
};

/**
 * The policies the rules freeze that take requests in this segment: one
 * reading of the frozen rules, for the engine's legality and the stores that
 * tell a bot seat its part in points alike.
 */
export const policiesIn = (
  rules: RoundRules,
  sequence: number,
): readonly InterjectionPolicy[] => {
  const segment = rules.segments[sequence];
  return segment === undefined
    ? []
    : rules.interaction.interjections.filter((policy) =>
        covers(policy, segment),
      );
};

/** The kind's policy if it takes requests in this segment, else null. */
export const policyIn = (
  rules: RoundRules,
  sequence: number,
  kind: InterjectionKind,
): InterjectionPolicy | null =>
  policiesIn(rules, sequence).find((policy) => policy.kind === kind) ?? null;

/**
 * Whether a policy's side or bench rule lets this seat ask against the
 * floor's owner, whatever the clock (INTJ-6): from another side under
 * `other-side`, from another bench under `other-bench`. Judges' kinds have
 * no side rule. Legality's refusal and a bot seat's part in points both
 * read this one rule.
 */
export const askableAgainst = (
  rules: { readonly sides: Parameters<typeof benchOfSide>[0] },
  policy: Pick<InterjectionPolicy, 'from'>,
  seat: SeatRef,
  owner: SeatRef | null,
): boolean => {
  const ownerSide = owner === null ? null : sideOfSeat(owner);
  const seatSide = sideOfSeat(seat);
  switch (policy.from) {
    case 'other-side':
      return ownerSide === null || seatSide !== ownerSide;
    case 'other-bench':
      return (
        seatSide !== null &&
        (ownerSide === null ||
          benchOfSide(rules.sides, seatSide) !==
            benchOfSide(rules.sides, ownerSide))
      );
    case 'judges':
    case 'non-debaters':
      return true;
  }
};

/**
 * Whether `other` asks alongside `seat` under a point's policy (BOTI-4): a
 * seat of its own side, or of its own bench under other-bench, whose accepted
 * point spends this seat's too. A seat is never its own ally, and an unsided
 * seat asks alongside nobody, so another speaker (the floor's owner among
 * them) never stands in its way.
 */
export const asksAlongside = (
  rules: { readonly sides: Parameters<typeof benchOfSide>[0] },
  policy: Pick<InterjectionPolicy, 'from'>,
  seat: SeatRef,
  other: SeatRef,
): boolean => {
  const side = sideOfSeat(seat);
  const otherSide = sideOfSeat(other);
  if (sameSeat(seat, other) || side === null || otherSide === null)
    return false;
  switch (policy.from) {
    case 'other-side':
      return side === otherSide;
    case 'other-bench': {
      const bench = benchOfSide(rules.sides, side);
      return bench !== null && bench === benchOfSide(rules.sides, otherSide);
    }
    case 'judges':
    case 'non-debaters':
      return false;
  }
};
