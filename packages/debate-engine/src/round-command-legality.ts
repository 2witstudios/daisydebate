import { isAbsentSeat, prepConsumedOf } from '@daisy/protocol/round';
import {
  benchOfSide,
  isDebatingSeat,
  isJudgeSeat,
  isModeratorSeat,
  sameSeat,
  sideOfSeat,
  type SideKey,
} from '@daisy/protocol/seats';
import type {
  InterjectionKind,
  InterjectionPolicy,
} from '@daisy/protocol/interjection';
import { leadSeatOf } from '@daisy/protocol/format-seating';
import {
  type RoundCommand,
  type RoundParticipantSeat,
} from '@daisy/protocol/runtime';
import { type RoundRules } from '@daisy/protocol/format';
import { forfeitsToOpponent } from './round-outcome';
import { debateInvariantIds } from './invariant-ids';
import {
  closedCount,
  debateHasEnded,
  prepExpiredBefore,
  type ClockSegment,
  type ClockState,
} from './round-clock-state';
import { policiesIn, policyIn } from '@daisy/protocol/interjection-coverage';
import {
  cooldownUntilMs,
  isRequesting,
  requestWindowOf,
} from './round-interjection';

/** Everything that decides whether one seat's command is legal at one instant. */
export type RoundCommandFacts = {
  readonly rules: RoundRules;
  /** The clock already advanced to `nowMs`. */
  readonly state: ClockState;
  readonly participants: readonly RoundParticipantSeat[];
  readonly seat: RoundParticipantSeat | null;
  readonly nowMs: number;
  /**
   * Whether bots interject in this Round (BOTI-6), as its Start round froze
   * it: a bot debater may ask for a point, and a bot speaker answers points.
   * Off, bots take no part in interjections (DEC-512).
   */
  readonly botInterjections: boolean;
};

/** Why a command is illegal, as data; `applyRoundCommand` raises it. */
export type RoundCommandRefusal =
  | {
      readonly kind: 'invariant';
      readonly id: string;
      readonly message: string;
    }
  | { readonly kind: 'conflict'; readonly message: string };

/**
 * A command this seat could press now, exactly as it would be sent (with the
 * segment it names), and whether the engine would accept it.
 */
export type RoundCommandOption = {
  readonly command: RoundCommand;
  readonly legal: boolean;
};

type Refusal = RoundCommandRefusal | null;

const violates = (id: string, message: string): RoundCommandRefusal => ({
  kind: 'invariant',
  id,
  message,
});
const conflict = (message: string): RoundCommandRefusal => ({
  kind: 'conflict',
  message,
});

const openRowOf = (state: ClockState): ClockSegment | undefined =>
  state.rows.find((row) => row.endedAtMs === null);

/** The side a seat debates for; null for an unsided seat, a judge or nobody. */
export const debateSideOf = (
  seat: RoundParticipantSeat | null,
): SideKey | null => (seat === null ? null : sideOfSeat(seat.seat));

/** Whether a seat is a competitor's: a side's or an unsided speaker's. */
const isDebater = (
  seat: RoundParticipantSeat | null,
): seat is RoundParticipantSeat => seat !== null && isDebatingSeat(seat.seat);

/** Whether this participant holds the segment's scheduled seat. */
const holdsLead = (
  seat: RoundParticipantSeat | null,
  segment: RoundRules['segments'][number] | undefined,
): boolean => {
  const lead = segment === undefined ? null : leadSeatOf(segment.speak);
  return seat !== null && lead !== null && sameSeat(seat.seat, lead);
};

/** The side a segment's scheduled seat argues for; null without one. */
const leadSideOf = (
  segment: RoundRules['segments'][number] | undefined,
): SideKey | null => {
  const lead = segment === undefined ? null : leadSeatOf(segment.speak);
  return lead === null ? null : sideOfSeat(lead);
};

/** The participant scheduled to a segment, if any. */
const scheduledSeatOf = (
  { rules, participants }: Pick<RoundCommandFacts, 'rules' | 'participants'>,
  sequence: number,
): RoundParticipantSeat | null =>
  participants.find((seat) => holdsLead(seat, rules.segments[sequence])) ??
  null;

/**
 * The segment prep is for now: the one after the live segment (prep called
 * ahead starts when it ends), or the one the gap leads to (INTX-2).
 */
const prepTargetOf = (state: ClockState): number => {
  const open = openRowOf(state);
  return open === undefined ? closedCount(state) : open.sequence + 1;
};

/** A press names the segment it meant; any other is stale, never applied (INTX-7). */
const staleRefusal = conflict(
  'That segment has already changed; the press is stale',
);
const stale = (expected: number, named: number): Refusal =>
  expected === named ? null : staleRefusal;

/**
 * Between segments, a press naming one that has already closed lost a race
 * to the clock: it is stale, a conflict, not an illegal move (INTX-7).
 */
const staleInGap = (state: ClockState, named: number): Refusal =>
  named < closedCount(state) ? staleRefusal : null;

/**
 * Prep may be spent before this segment by this side: the format has prep, the
 * segment exists and is the side's own, its type is spendable, the budget has
 * not expired, and some of it is left.
 */
const prepSpendableRefusal = (
  { rules, state }: RoundCommandFacts,
  side: SideKey,
  target: number,
): Refusal => {
  const { inRoundPrep } = rules;
  if (inRoundPrep === null)
    return violates(
      debateInvariantIds.prepRequiresCapability,
      'The resolved rules have no in-round prep',
    );
  const id = debateInvariantIds.prepRequiresSpendableSegment;
  const upcoming = rules.segments[target];
  if (!upcoming) return violates(id, 'No segment remains to prep for');
  if (leadSideOf(upcoming) !== side)
    return violates(id, 'Prep runs before the prepping side’s own segment');
  if (!inRoundPrep.spendableBefore.includes(upcoming.type))
    return violates(
      id,
      `Prep is not spendable before a ${upcoming.type} segment`,
    );
  if (prepExpiredBefore(rules, target))
    return violates(
      id,
      `Prep expired at segment ${inRoundPrep.expiresAtSegment}`,
    );
  return prepConsumedOf(state.checkpoint, side) >= inRoundPrep.budgetMsPerSide
    ? violates(
        debateInvariantIds.prepRequiresBudget,
        'The side’s prep budget is spent',
      )
    : null;
};

/**
 * Either debater of the side that speaks next calls prep, during the previous
 * segment or in the gap (INTX-2). Only one prep exists at a time.
 */
const startPrepRefusal = (
  facts: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'start_prep' }>,
): Refusal => {
  const { rules, state, seat } = facts;
  if (state.lifecycle.status !== 'active')
    return conflict('Only an active round spends prep');
  if (rules.inRoundPrep === null)
    return violates(
      debateInvariantIds.prepRequiresCapability,
      'The resolved rules have no in-round prep',
    );
  const side = debateSideOf(seat);
  if (!isDebater(seat) || side === null)
    return conflict('Prep belongs to a seated debater');
  const target = prepTargetOf(state);
  const staleness = stale(target, command.sequence);
  if (staleness !== null) return staleness;
  switch (state.checkpoint.prep.phase) {
    case 'called':
      return conflict('Prep is already called');
    case 'running':
      return conflict('Prep is already running');
    case 'lead':
      return conflict('Prep has ended and the speech is about to start');
    case 'idle':
      return prepSpendableRefusal(facts, side, target);
  }
};

/** A side takes back the prep it called, before the segment it waits on ends. */
const cancelPrepRefusal = (
  { state, seat }: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'cancel_prep' }>,
): Refusal => {
  const { prep } = state.checkpoint;
  if (prep.phase !== 'called') return conflict('No prep is called');
  const staleness = stale(prepTargetOf(state), command.sequence);
  if (staleness !== null) return staleness;
  return isDebater(seat) && debateSideOf(seat) === prep.side
    ? null
    : conflict('Only the side that called prep cancels it');
};

/** Either debater of the prepping side ends its running prep (INTX-3). */
const startSpeechRefusal = (
  { state, seat }: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'start_speech' }>,
): Refusal => {
  const { prep } = state.checkpoint;
  // Prep that ran out an instant before the press is a race, not corruption.
  if (prep.phase === 'lead')
    return conflict('Prep has already ended and the speech is about to start');
  if (prep.phase !== 'running')
    return violates(
      debateInvariantIds.startSpeechRequiresPrep,
      'A speech opens out of the prepping side’s prep',
    );
  const staleness = stale(closedCount(state), command.sequence);
  if (staleness !== null) return staleness;
  return isDebater(seat) && debateSideOf(seat) === prep.side
    ? null
    : conflict('Only the prepping side ends its own prep');
};

/**
 * The scheduled seat ends its own segment early. In cross-examination the
 * asker always may, whatever the speech-yield setting (ADR 0096, INTX-9), and
 * a person on the answering side may when a bot asks, since a bot never ends
 * one itself.
 */
const yieldRefusal = (
  facts: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'yield' }>,
): Refusal => {
  const { rules, state, seat } = facts;
  const id = debateInvariantIds.yieldRequiresFloor;
  const open = openRowOf(state);
  if (open === undefined)
    return (
      staleInGap(state, command.sequence) ??
      violates(id, 'Yielding requires a live segment')
    );
  const staleness = stale(open.sequence, command.sequence);
  if (staleness !== null) return staleness;
  const segment = rules.segments[open.sequence];
  if (segment?.type === 'cross_ex') {
    if (holdsLead(seat, segment)) return null;
    const asker = scheduledSeatOf(facts, open.sequence);
    const answering =
      isDebater(seat) &&
      seat.kind === 'human' &&
      debateSideOf(seat) !== null &&
      debateSideOf(seat) !== leadSideOf(segment);
    return asker?.kind === 'bot' && answering
      ? null
      : violates(id, 'Only the asker ends cross-examination early');
  }
  if (!holdsLead(seat, segment))
    return violates(id, 'Only the scheduled seat ends its own segment');
  return rules.interaction.yield?.allowed === true
    ? null
    : violates(id, 'The resolved rules forbid yielding');
};

/** The live segment an interjection command names, if it takes any interjection. */
const interjectionContext = (
  facts: RoundCommandFacts,
  sequence: number,
):
  | { readonly refusal: RoundCommandRefusal }
  | {
      readonly refusal: null;
      readonly open: ClockSegment;
      /** The seat the segment is scheduled to: the speaker, the asker, or nobody. */
      readonly owner: RoundParticipantSeat | null;
    } => {
  const open = openRowOf(facts.state);
  const id = debateInvariantIds.interjectionRequiresPolicy;
  if (open === undefined)
    return {
      refusal:
        staleInGap(facts.state, sequence) ??
        violates(id, 'Interjections need a live segment'),
    };
  const staleness = stale(open.sequence, sequence);
  if (staleness !== null) return { refusal: staleness };
  if (policiesIn(facts.rules, open.sequence).length === 0)
    return { refusal: violates(id, 'This segment takes no interjections') };
  return {
    refusal: null,
    open,
    owner: scheduledSeatOf(facts, open.sequence),
  };
};

/**
 * A seat in the Round that has not left it. A bot's seat is present on the
 * same terms as a person's: until it leaves, it is in the Round.
 */
const presentSeat = (
  { state }: RoundCommandFacts,
  seat: RoundParticipantSeat | null | undefined,
): seat is RoundParticipantSeat =>
  seat !== null &&
  seat !== undefined &&
  !isAbsentSeat(state.checkpoint, seat.id);

/** A person in the Round who has not left it. */
const presentPerson = (
  facts: RoundCommandFacts,
  seat: RoundParticipantSeat | null | undefined,
): seat is RoundParticipantSeat =>
  presentSeat(facts, seat) && seat.kind === 'human';

/**
 * Whether this present seat answers as the speaker: a person always, and a
 * bot debater only where the Round's bots interject (BOTI-6).
 */
const answersAsSpeaker = (
  facts: RoundCommandFacts,
  owner: RoundParticipantSeat | null,
): owner is RoundParticipantSeat =>
  presentPerson(facts, owner) ||
  (facts.botInterjections &&
    presentSeat(facts, owner) &&
    owner.kind === 'bot' &&
    isDebater(owner));

/**
 * Whether a bot may ask for this kind of interjection: only a bot debater,
 * only for a point of information, and only where the Round's bots
 * interject (BOTI-6). A bot never asks a bench question or raises a hand,
 * and an AI judge never asks at all.
 */
const botAsks = (
  facts: RoundCommandFacts,
  seat: RoundParticipantSeat,
  policy: InterjectionPolicy,
): boolean =>
  facts.botInterjections && isDebater(seat) && policy.kind === 'poi';

/**
 * Who answers a kind's requests in this segment: its scheduled seat, the
 * moderator, or nobody because the policy grants at once. Null when the one
 * who would answer is absent or missing, or a bot where the Round's bots do
 * not interject, so nobody may ask.
 */
const granterOf = (
  facts: RoundCommandFacts,
  policy: InterjectionPolicy,
  owner: RoundParticipantSeat | null,
): RoundParticipantSeat | 'auto' | null => {
  switch (policy.grant) {
    case 'auto':
      return 'auto';
    case 'speaker':
      return answersAsSpeaker(facts, owner) ? owner : null;
    case 'moderator': {
      const moderator = facts.participants.find((seat) =>
        isModeratorSeat(seat.seat),
      );
      return presentPerson(facts, moderator) ? moderator : null;
    }
  }
};

/** Whether this seat is the granter of this policy in this segment. */
const grants = (
  facts: RoundCommandFacts,
  policy: InterjectionPolicy,
  owner: RoundParticipantSeat | null,
  seat: RoundParticipantSeat,
): boolean => {
  const granter = granterOf(facts, policy, owner);
  return granter !== 'auto' && granter?.id === seat.id;
};

/**
 * Who may ask for this kind of interjection at all, whatever the clock
 * (INTJ-6, INTJ-10, DEC-522): the policy's requesters relative to the
 * segment's owner, a person (or, where the Round's bots interject, a bot
 * debater asking a point), with someone there to answer. The refusal and
 * the option list both ask this.
 */
const requesterRefusal = (
  facts: RoundCommandFacts,
  seat: RoundParticipantSeat,
  policy: InterjectionPolicy,
  owner: RoundParticipantSeat | null,
): Refusal => {
  if (owner?.id === seat.id)
    return conflict('The floor’s owner does not ask for their own floor');
  const seatSide = debateSideOf(seat);
  const ownerSide = debateSideOf(owner);
  switch (policy.from) {
    case 'other-side':
      if (!isDebater(seat)) return conflict('Only a seated debater offers');
      if (ownerSide !== null && seatSide === ownerSide)
        return conflict('Only the other side offers a point of information');
      break;
    case 'other-bench':
      if (!isDebater(seat) || seatSide === null)
        return conflict('Only a seated debater offers');
      if (
        ownerSide !== null &&
        benchOfSide(facts.rules.sides, seatSide) ===
          benchOfSide(facts.rules.sides, ownerSide)
      )
        return conflict('Only the other bench offers a point of information');
      break;
    case 'judges':
    case 'non-debaters':
      if (!isJudgeSeat(seat.seat)) return conflict('Only a seated judge asks');
      break;
  }
  if (seat.kind === 'bot' && !botAsks(facts, seat, policy))
    return conflict('A bot does not ask for the floor');
  if (granterOf(facts, policy, owner) !== null) return null;
  if (
    policy.grant === 'speaker' &&
    owner?.kind === 'bot' &&
    !facts.botInterjections
  )
    return conflict('A bot speaker takes no points of information');
  return policy.grant === 'speaker'
    ? conflict('The speaker has left the Round')
    : conflict('Nobody is here to answer the request');
};

/**
 * A seat asks for the floor as one kind of interjection (INTJ-3): a
 * requester the policy names, outside the protected start and end, while
 * nobody holds the floor unless the kind queues, asking once, and with no
 * cooldown running (INTJ-8).
 */
const requestRefusal = (
  facts: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'request_floor' }>,
): Refusal => {
  const context = interjectionContext(facts, command.sequence);
  if (context.refusal !== null) return context.refusal;
  const { seat, nowMs, state } = facts;
  const policy = policyIn(facts.rules, context.open.sequence, command.kind);
  if (policy === null)
    return violates(
      debateInvariantIds.interjectionRequiresPolicy,
      'This segment takes no interjection of that kind',
    );
  if (seat === null) return conflict('Only a seat asks for the floor');
  const eligibility = requesterRefusal(facts, seat, policy, context.owner);
  if (eligibility !== null) return eligibility;
  const { opensAtMs, closesAtMs } = requestWindowOf(
    facts.state,
    facts.rules,
    context.open,
    policy,
    nowMs,
  );
  if (nowMs < opensAtMs)
    return conflict('The protected start is still running');
  if (nowMs >= closesAtMs) return conflict('The protected end has begun');
  const interjection = state.checkpoint.interjection;
  if (interjection.phase === 'speaking') {
    if (interjection.holder_participant_id === seat.id)
      return conflict('This seat holds the floor');
    if (policy.grant !== 'auto')
      return conflict('An interjection is being given');
  }
  if (isRequesting(interjection, seat.id))
    return conflict('This seat is already asking');
  return cooldownUntilMs(
    state.checkpoint.request_cooldowns,
    seat.id,
    command.kind,
    nowMs,
  ) === null
    ? null
    : conflict('This seat waits out its cooldown before asking again');
};

/** A standing or queued request is its seat's own to withdraw. */
const withdrawRequestRefusal = (
  facts: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'withdraw_request' }>,
): Refusal => {
  const context = interjectionContext(facts, command.sequence);
  if (context.refusal !== null) return context.refusal;
  const seat = facts.seat;
  return seat !== null &&
    isRequesting(facts.state.checkpoint.interjection, seat.id)
    ? null
    : conflict('This seat has no standing request');
};

/** The granter gives one standing request the floor, before the protected end (INTJ-3). */
const grantRefusal = (
  facts: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'grant_floor' }>,
): Refusal => {
  const context = interjectionContext(facts, command.sequence);
  if (context.refusal !== null) return context.refusal;
  const interjection = facts.state.checkpoint.interjection;
  const request =
    interjection.phase === 'requested'
      ? interjection.requests.find(
          (one) => one.participant_id === command.requesterParticipantId,
        )
      : undefined;
  if (request === undefined)
    return conflict('That request is no longer standing');
  const policy = policyIn(facts.rules, context.open.sequence, request.kind);
  const seat = facts.seat;
  if (
    policy === null ||
    seat === null ||
    !grants(facts, policy, context.owner, seat)
  )
    return conflict('Only the one who answers this request grants it');
  return facts.nowMs >=
    requestWindowOf(facts.state, facts.rules, context.open, policy, facts.nowMs)
      .closesAtMs
    ? conflict('The protected end has begun')
    : null;
};

/** The kinds this seat answers in this segment. */
const kindsAnsweredBy = (
  facts: RoundCommandFacts,
  sequence: number,
  owner: RoundParticipantSeat | null,
  seat: RoundParticipantSeat | null,
): readonly InterjectionKind[] =>
  seat === null
    ? []
    : policiesIn(facts.rules, sequence)
        .filter((policy) => grants(facts, policy, owner, seat))
        .map((policy) => policy.kind);

/** The kinds this seat answers in the live segment (legality's one rule, for the decline). */
export const kindsAnsweredNow = (
  facts: RoundCommandFacts,
): readonly InterjectionKind[] => {
  const open = openRowOf(facts.state);
  return open === undefined
    ? []
    : kindsAnsweredBy(
        facts,
        open.sequence,
        scheduledSeatOf(facts, open.sequence),
        facts.seat,
      );
};

/** The granter declines every standing request they answer at once. */
const declineRequestsRefusal = (
  facts: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'decline_requests' }>,
): Refusal => {
  const context = interjectionContext(facts, command.sequence);
  if (context.refusal !== null) return context.refusal;
  const kinds = kindsAnsweredBy(
    facts,
    context.open.sequence,
    context.owner,
    facts.seat,
  );
  const interjection = facts.state.checkpoint.interjection;
  return interjection.phase === 'requested' &&
    interjection.requests.some((one) => kinds.includes(one.kind))
    ? null
    : conflict('No request you answer is standing');
};

/**
 * The holder concludes, or the floor's owner (or the kind's granter) takes
 * the floor back, before the interjection's maximum (INTJ-3).
 */
const endInterjectionRefusal = (
  facts: RoundCommandFacts,
  command: Extract<RoundCommand, { type: 'end_interjection' }>,
): Refusal => {
  const context = interjectionContext(facts, command.sequence);
  if (context.refusal !== null) return context.refusal;
  const interjection = facts.state.checkpoint.interjection;
  if (interjection.phase !== 'speaking')
    return conflict('No interjection is being given');
  return endsInterjection(facts, context.open.sequence, context.owner)
    ? null
    : conflict('Only the holder or the floor’s owner ends it');
};

/** Whether this seat may end the speaking interjection: its holder, the floor's owner, or its granter. */
const endsInterjection = (
  facts: RoundCommandFacts,
  sequence: number,
  owner: RoundParticipantSeat | null,
): boolean => {
  const interjection = facts.state.checkpoint.interjection;
  const seat = facts.seat;
  if (interjection.phase !== 'speaking' || seat === null) return false;
  if (seat.id === interjection.holder_participant_id || seat.id === owner?.id)
    return true;
  const policy = policyIn(facts.rules, sequence, interjection.kind);
  return policy !== null && grants(facts, policy, owner, seat);
};

/**
 * Once the debate is over the Round waits for its ballot, so leaving has
 * nothing left to forfeit and must not pre-empt the judges (ADR 0070). A
 * forfeit hands the win to the other side, so only a two-sided Round decided
 * by a winner has one; anywhere else a debater who leaves is absent and the
 * Round goes on (TAB-6.2).
 */
const forfeitRefusal = ({ rules, state, seat }: RoundCommandFacts) => {
  if (debateHasEnded(state, rules.segments.length))
    return conflict('The debate is over; there is nothing to forfeit');
  if (debateSideOf(seat) === null) return conflict('A seated debater forfeits');
  return forfeitsToOpponent(rules)
    ? null
    : conflict('Only a two-sided Round is forfeited to the other side');
};

/**
 * Leaving a Round no forfeit ends (TAB-6.8): a seated competitor, while the
 * debate runs, leaves and is absent from then on; the Round goes on, and
 * attendance abandons it only once no speaking seat is present. A two-sided
 * Round decided by a winner is forfeited instead.
 */
const leaveRefusal = ({ rules, state, seat }: RoundCommandFacts) => {
  if (debateHasEnded(state, rules.segments.length))
    return conflict('The debate is over; there is nothing to leave');
  if (!isDebater(seat)) return conflict('A seated competitor leaves');
  if (forfeitsToOpponent(rules))
    return conflict('A two-sided Round is forfeited, not left');
  return state.lifecycle.status === 'active'
    ? null
    : conflict('Only a running debate is left');
};

/** A seat that left is absent from then on: it commands nothing more. */
const absentRefusal = ({ state, seat }: RoundCommandFacts) =>
  seat !== null && isAbsentSeat(state.checkpoint, seat.id)
    ? conflict('This seat has left the Round')
    : null;

/** Why this command, as named, is illegal for this seat now. */
const commandRefusal = (
  facts: RoundCommandFacts,
  command: RoundCommand,
): Refusal => {
  switch (command.type) {
    case 'start_prep':
      return startPrepRefusal(facts, command);
    case 'cancel_prep':
      return cancelPrepRefusal(facts, command);
    case 'start_speech':
      return startSpeechRefusal(facts, command);
    case 'yield':
      return yieldRefusal(facts, command);
    case 'request_floor':
      return requestRefusal(facts, command);
    case 'withdraw_request':
      return withdrawRequestRefusal(facts, command);
    case 'grant_floor':
      return grantRefusal(facts, command);
    case 'decline_requests':
      return declineRequestsRefusal(facts, command);
    case 'end_interjection':
      return endInterjectionRefusal(facts, command);
    case 'forfeit':
      return forfeitRefusal(facts);
    case 'leave':
      return leaveRefusal(facts);
  }
};

/** Why the Round takes no command at all now, or null when it takes one. */
const standingRefusal = (facts: RoundCommandFacts): Refusal => {
  const { status } = facts.state.lifecycle;
  if (status === 'completed')
    return violates(
      debateInvariantIds.completedIsTerminal,
      'Completed rounds are terminal',
    );
  if (status === 'abandoned')
    return conflict('An abandoned round takes no commands');
  if (facts.state.checkpoint.incident.phase !== 'none')
    return conflict('A platform incident holds this round');
  return null;
};

/** Why this seat may not run this command now, or null when it may. */
export const roundCommandRefusal = (
  facts: RoundCommandFacts,
  command: RoundCommand,
): Refusal =>
  standingRefusal(facts) ??
  absentRefusal(facts) ??
  commandRefusal(facts, command);

/**
 * The commands this seat is offered now, each as it would be sent. An offered
 * command can be illegal for the moment (an offer inside protected time); one
 * that is not offered has no meaning for this seat here.
 */
export const roundCommandOptions = (
  facts: RoundCommandFacts,
): readonly RoundCommandOption[] => {
  const { rules, state, seat } = facts;
  if (
    seat === null ||
    standingRefusal(facts) !== null ||
    absentRefusal(facts) !== null ||
    debateHasEnded(state, rules.segments.length)
  )
    return [];
  const option = (command: RoundCommand): RoundCommandOption => ({
    command,
    legal: roundCommandRefusal(facts, command) === null,
  });
  // A judge or the moderator only asks for, answers or ends interjections.
  if (!isDebater(seat)) return interjectionOptions(facts, seat).map(option);
  // Leaving forfeits a two-sided winner Round; anywhere else it is absence.
  const leave = option(
    forfeitsToOpponent(rules) ? { type: 'forfeit' } : { type: 'leave' },
  );
  return [
    ...prepOptions(facts, seat).map(option),
    ...segmentOptions(facts, seat).map(option),
    leave,
  ];
};

/** What this seat may press about prep now: call, cancel or end it. */
const prepOptions = (
  { rules, state }: RoundCommandFacts,
  seat: RoundParticipantSeat,
): readonly RoundCommand[] => {
  const side = debateSideOf(seat);
  if (rules.inRoundPrep === null || side === null) return [];
  const { prep } = state.checkpoint;
  const target = prepTargetOf(state);
  switch (prep.phase) {
    case 'running':
      return prep.side === side
        ? [{ type: 'start_speech', sequence: closedCount(state) }]
        : [];
    case 'called':
      return prep.side === side
        ? [{ type: 'cancel_prep', sequence: target }]
        : [];
    case 'lead':
      return [];
    case 'idle': {
      // Offered before every segment of the side's the format lets prep
      // precede; spent or expired, it stays offered and illegal.
      const upcoming = rules.segments[target];
      return upcoming !== undefined &&
        leadSideOf(upcoming) === side &&
        rules.inRoundPrep.spendableBefore.includes(upcoming.type)
        ? [{ type: 'start_prep', sequence: target }]
        : [];
    }
  }
};

/** What this seat may press in the live segment: end it, or its points of information. */
const segmentOptions = (
  facts: RoundCommandFacts,
  seat: RoundParticipantSeat,
): readonly RoundCommand[] => {
  const open = openRowOf(facts.state);
  if (open === undefined) return [];
  const sequence = open.sequence;
  const segment = facts.rules.segments[sequence];
  const ends: readonly RoundCommand[] =
    yieldRefusal(facts, { type: 'yield', sequence }) === null ||
    holdsLead(seat, segment)
      ? [{ type: 'yield', sequence }]
      : [];
  const interjections = interjectionOptions(facts, seat);
  // The holder of the floor only gives it back.
  const interjection = facts.state.checkpoint.interjection;
  if (
    interjection.phase === 'speaking' &&
    interjection.holder_participant_id === seat.id
  )
    return interjections;
  return [...ends, ...interjections];
};

/**
 * What this seat may press about the live segment's interjections (INTJ-3):
 * as a granter, each standing request it answers and a decline; as the
 * holder, the floor's owner or the granter, the end; as a requester of a
 * kind the segment takes, a request or its withdrawal. Offered whatever the
 * clock: protected time and cooldowns make an option illegal, not absent.
 */
const interjectionOptions = (
  facts: RoundCommandFacts,
  seat: RoundParticipantSeat,
): readonly RoundCommand[] => {
  const open = openRowOf(facts.state);
  if (open === undefined) return [];
  const { sequence } = open;
  const policies = policiesIn(facts.rules, sequence);
  if (policies.length === 0) return [];
  const owner = scheduledSeatOf(facts, sequence);
  const interjection = facts.state.checkpoint.interjection;
  const answered = kindsAnsweredBy(facts, sequence, owner, seat);
  const grantable =
    interjection.phase === 'requested'
      ? interjection.requests.filter((one) => answered.includes(one.kind))
      : [];
  const answers: readonly RoundCommand[] =
    grantable.length > 0
      ? [
          ...grantable.map((one): RoundCommand => ({
            type: 'grant_floor',
            sequence,
            requesterParticipantId: one.participant_id,
          })),
          { type: 'decline_requests', sequence },
        ]
      : [];
  const ends: readonly RoundCommand[] = endsInterjection(
    { ...facts, seat },
    sequence,
    owner,
  )
    ? [{ type: 'end_interjection', sequence }]
    : [];
  const asks: readonly RoundCommand[] = isRequesting(interjection, seat.id)
    ? [{ type: 'withdraw_request', sequence }]
    : policies
        .filter(
          (policy) => requesterRefusal(facts, seat, policy, owner) === null,
        )
        .map((policy) => ({
          type: 'request_floor',
          sequence,
          kind: policy.kind,
        }));
  const holding =
    interjection.phase === 'speaking' &&
    interjection.holder_participant_id === seat.id;
  return [...answers, ...ends, ...(holding ? [] : asks)];
};
