import type { FloorPress, PressOutcome } from './floor-press';
import { floorEvents, orderedOffers, type FloorView } from './floor-view';
import { offerInstants } from './offer-instants';
import { answerDueAtMs, pointAnswer, type PointPolicy } from './point-decision';

/**
 * A bot seat's part in its speech's points of information (BOTI-1 to
 * BOTI-5), as one value. The speech's owner answers offers, yields the floor
 * to a granted point at its sentence boundary and replies when it ends; an
 * opponent prepares a voiced question, offers it at its seeded instants and
 * ends its own point once the question is said. Every press is decided from
 * the stored Round as last read (`FloorView`), never from what the seat
 * remembers pressing: what it remembers is only that a press is in flight,
 * so it never sends two at once (DEC-538).
 */
export type PointPart = OwnerPart | OpponentPart;

type OwnerPart = { readonly role: 'owner' } &
  /**
   * Speaking, answering standing offers at its next sentence end or before
   * they lapse. `answeredAt` is the Round version a press was answered at,
   * committed or refused: a refusal is final for that decision and a commit
   * moves the Round, so nothing is pressed again until a read shows the
   * Round past that version. A press whose answer was lost leaves it unset,
   * and is decided afresh from what is stored.
   */
  (
    | { readonly phase: 'speaking'; readonly answeredAt: number | null }
    /**
     * A grant or a decline sent at this version. Once its answer is in, the
     * owner waits for a fresh read of the stored Round before deciding again,
     * so a press whose answer was lost is never repeated on a stale read.
     */
    | {
        readonly phase: 'answering';
        readonly version: number;
        /**
         * A grant holds the speech at the boundary it was given at, as does a
         * restart not yet read; a decline does not.
         */
        readonly granting: boolean;
        readonly answer: 'pending' | PressOutcome;
      }
    /** A point holds the floor: the speech is held at its sentence boundary, its reply prepared. */
    | {
        readonly phase: 'yielded';
        readonly holder: string;
        readonly reply: Reply;
      }
    /**
     * Its speech is said: it takes no point it could not resume after, and
     * declines each offer at once rather than let one lapse (BOTI-2). `press`
     * is its decline in flight or answered, at the version it was sent at.
     */
    | {
        readonly phase: 'done';
        readonly press: {
          readonly version: number;
          readonly answer: 'pending' | PressOutcome;
        } | null;
      }
    /** The point ended: the reply is said at the boundary the speech is held at, then it resumes. */
    | {
        readonly phase: 'replying';
        readonly holder: string;
        readonly reply: Exclude<Reply, 'failed'> | 'thanks';
        /** When the fixed "Thank you." stands in for a reply not ready in time (database ms). */
        readonly fallbackAtMs: number;
      }
  );

/**
 * The reply to a point: being prepared, voiced and in hand, or failed (then
 * "Thank you." is said at once when the point ends).
 */
type Reply = 'preparing' | 'ready' | 'failed';

type OpponentPart = { readonly role: 'opponent' } &
  /** Waiting for instant `next` to come near enough to prepare for it. */
  (
    | { readonly phase: 'waiting'; readonly next: Instant }
    /**
     * The question for instant `next`, being prepared (`ready` false) or
     * generated and fully voiced (`ready` true): it is offered only in hand.
     */
    | {
        readonly phase: 'questioning';
        readonly next: Instant;
        readonly ready: boolean;
      }
    /**
     * Its offer at instant `next` sent. Once its answer is in, the seat waits
     * for a fresh read before deciding again.
     */
    | {
        readonly phase: 'offering';
        readonly next: Instant;
        /** The Round version the offer was sent against. */
        readonly version: number;
        readonly answer: 'pending' | PressOutcome;
      }
    /** Its offer at instant `next` stands. */
    | { readonly phase: 'offered'; readonly next: Instant }
    /** Its point granted: the question plays, then it ends the point itself. */
    | { readonly phase: 'asking' }
    /** The question said: it ends the point while the Round says it still holds it. */
    | {
        readonly phase: 'ending';
        /** The Round version the end was sent against. */
        readonly version: number;
        readonly answer: 'pending' | PressOutcome;
      }
    /** Nothing more to offer in this speech. */
    | { readonly phase: 'done' }
  );

/** One of the opponent's two seeded instants. */
type Instant = 0 | 1;

/** What a seat knows of its speech, fixed for the claim. */
export type PointRules = {
  readonly roundId: string;
  readonly sequence: number;
  /** The claim's own seat. */
  readonly self: string;
  readonly role: 'owner' | 'opponent';
  /** The seats whose accepted point spends this seat's: its side, or its bench. */
  readonly allies: readonly string[];
  /** Seats in seat order: two offers asked at one instant are ordered by it. */
  readonly seatOrder: readonly string[];
  readonly policy: PointPolicy;
  /** The speech's scheduled length. */
  readonly speechMs: number;
  /** When each of this seat's own lines stored in the segment at its claim ended. */
  readonly ownLinesEndedAtMs: readonly number[];
};

export type PointEvent =
  /** A poll of the stored Round, beside the poll before it. */
  | {
      readonly type: 'read';
      readonly before: FloorView | null;
      readonly view: FloorView;
    }
  /** The owner reached the end of a sentence, at this database instant. */
  | { readonly type: 'boundary'; readonly nowMs: number }
  /** A timer the part asked for came due, at this database instant. */
  | { readonly type: 'due'; readonly nowMs: number }
  /** A press's answer. */
  | { readonly type: 'answered'; readonly outcome: PressOutcome }
  /** The question or the reply is voiced and in hand. */
  | { readonly type: 'line-ready' }
  /** It could not be prepared. */
  | { readonly type: 'line-failed' }
  /** The question or the reply was said (the reply: handed to the speech to say). */
  | { readonly type: 'line-said' }
  /** The owner's speech has nothing more to say: its last phrase was said, or it ended. */
  | { readonly type: 'speech-done' };

export type PointEffect =
  | {
      readonly kind: 'press';
      readonly press: FloorPress;
      readonly expectedVersion: number;
    }
  | { readonly kind: 'prepare-question' }
  | { readonly kind: 'prepare-reply'; readonly holder: string }
  /** Play the question now: the point is this seat's. */
  | { readonly kind: 'ask' }
  /** Forget a prepared line that will not be said. */
  | { readonly kind: 'drop-line' }
  /** Wake the part at this database instant. */
  | { readonly kind: 'wake-at'; readonly atMs: number };

type Step = {
  readonly part: PointPart;
  readonly effects: readonly PointEffect[];
};

/** How late an instant's offer may still be sent; later, the instant has passed. */
export const OFFER_GRACE_MS = 2_000;
/** How long before an instant its question starts being prepared. */
export const PREPARE_LEAD_MS = 10_000;
/** A reply not ready this long after the point ended is replaced by "Thank you." */
export const REPLY_WAIT_MS = 1_500;

/**
 * A claim's part before its first read. A speaker restarted after lines of
 * its speech starts `answering`, its speech held until it has read the
 * stored Round (BOTI-5): a point it granted before the restart may hold the
 * floor, and then it yields, replies and only then continues.
 */
export const initialPointPart = (rules: PointRules): PointPart =>
  rules.role === 'owner'
    ? rules.ownLinesEndedAtMs.length > 0
      ? {
          role: 'owner',
          phase: 'answering',
          version: 0,
          granting: true,
          answer: 'unknown',
        }
      : { role: 'owner', phase: 'speaking', answeredAt: null }
    : { role: 'opponent', phase: 'waiting', next: 0 };

/** The speech's window for offers: its protected start to its protected end. */
export const offerWindow = (view: FloorView, policy: PointPolicy) => ({
  opensAtMs:
    view.segment.dueAtMs - view.segment.durationMs + policy.protectedStartMs,
  closesAtMs: view.segment.dueAtMs - policy.protectedEndMs,
});

/**
 * Whether the owner's speech is held at its sentence boundary now: from the
 * grant it gave there until the point ends and its reply is ready.
 */
export const holdsSpeech = (part: PointPart): boolean =>
  part.role === 'owner' &&
  (part.phase === 'yielded' ||
    (part.phase === 'answering' && part.granting) ||
    (part.phase === 'replying' && part.reply === 'preparing'));

/** What the owner says at the boundary it is held at, once the point has ended. */
export const replyToSay = (part: PointPart): 'reply' | 'thanks' | null =>
  part.role === 'owner' &&
  part.phase === 'replying' &&
  part.reply !== 'preparing'
    ? part.reply === 'ready'
      ? 'reply'
      : 'thanks'
    : null;

/** Who holds the floor beside its owner, a point or not. */
const holderOf = (view: FloorView): string | null =>
  view.interjection.phase === 'speaking'
    ? view.interjection.holderParticipantId
    : null;
/** Who holds a point of information: a bench question or a hand is not one. */
const pointHolderOf = (view: FloorView): string | null =>
  view.interjection.phase === 'speaking' && view.interjection.point
    ? view.interjection.holderParticipantId
    : null;

const NOTHING = (part: PointPart): Step => ({ part, effects: [] });

/** The owner's answer to the offers standing, if it is time to give one. */
function ownerAnswer(
  part: Extract<OwnerPart, { phase: 'speaking' }>,
  view: FloorView,
  rules: PointRules,
  nowMs: number,
  atBoundary: boolean,
): Step {
  const offers = orderedOffers(view, (id) => rules.seatOrder.indexOf(id));
  const dueAtMs = answerDueAtMs(offers, rules.policy, view.segment.dueAtMs);
  if (
    dueAtMs === null ||
    (part.answeredAt !== null && view.version <= part.answeredAt)
  )
    return NOTHING(part);
  if (!atBoundary && nowMs < dueAtMs)
    return { part, effects: [{ kind: 'wake-at', atMs: dueAtMs }] };
  const answer = pointAnswer({
    offers,
    nowMs,
    policy: rules.policy,
    speechMs: rules.speechMs,
    dueAtMs: view.segment.dueAtMs,
    taken: view.points
      .filter((point) => point.participantId !== rules.self)
      .map((point) => point.endedAtMs),
  });
  if (answer === null) return NOTHING(part);
  const press: FloorPress =
    answer.kind === 'accept'
      ? {
          type: 'grant_floor',
          requesterParticipantId: answer.requesterParticipantId,
        }
      : { type: 'decline_requests' };
  return {
    part: {
      role: 'owner',
      phase: 'answering',
      version: view.version,
      granting: answer.kind === 'accept',
      answer: 'pending',
    },
    effects: [{ kind: 'press', press, expectedVersion: view.version }],
  };
}

/** After its speech: each offer standing is declined once, from a read past its last decline. */
function declineAfterSpeech(
  part: Extract<OwnerPart, { phase: 'done' }>,
  view: FloorView,
): Step {
  const { press } = part;
  if (
    press !== null &&
    (press.answer === 'pending' ||
      ((press.answer === 'committed' || press.answer === 'refused') &&
        view.version <= press.version))
  )
    return NOTHING(part);
  return view.interjection.phase === 'requested' &&
    view.interjection.requests.length > 0
    ? {
        part: {
          role: 'owner',
          phase: 'done',
          press: { version: view.version, answer: 'pending' },
        },
        effects: [
          {
            kind: 'press',
            press: { type: 'decline_requests' },
            expectedVersion: view.version,
          },
        ],
      }
    : NOTHING(part);
}

function ownerRead(
  part: OwnerPart,
  before: FloorView | null,
  view: FloorView,
  rules: PointRules,
): Step {
  if (part.phase === 'done') return declineAfterSpeech(part, view);
  const holder = pointHolderOf(view);
  // A point granted to someone else: the speech yields to it.
  if (holder !== null && holder !== rules.self)
    return part.phase === 'yielded' && part.holder === holder
      ? NOTHING(part)
      : {
          part: {
            role: 'owner',
            phase: 'yielded',
            holder,
            reply: 'preparing',
          },
          effects: [{ kind: 'prepare-reply', holder }],
        };
  // It ended, by its holder, its maximum or anyone: the reply is owed. The
  // bot itself never ends a point early.
  const ended =
    holder === null ||
    floorEvents(before, view).some((change) => change.type === 'point-ended');
  if (part.phase === 'yielded' && ended) {
    const fallbackAtMs = view.nowMs + REPLY_WAIT_MS;
    const reply = part.reply === 'failed' ? 'thanks' : part.reply;
    return {
      part: {
        role: 'owner',
        phase: 'replying',
        holder: part.holder,
        reply,
        fallbackAtMs,
      },
      effects:
        reply === 'preparing' ? [{ kind: 'wake-at', atMs: fallbackAtMs }] : [],
    };
  }
  // A press answered: the decision is made again from this fresh read, but
  // not on the version it was answered at; an unknown answer is decided
  // again from what is stored.
  if (part.phase === 'answering' && part.answer !== 'pending')
    // A committed press moved the Round: a read not yet past it is stale,
    // and a grant keeps the speech held until the point shows.
    return part.answer === 'committed' && view.version <= part.version
      ? NOTHING(part)
      : ownerAnswer(
          {
            role: 'owner',
            phase: 'speaking',
            // Only a refusal or a commit settles the decision at its version.
            answeredAt:
              part.answer === 'refused' || part.answer === 'committed'
                ? part.version
                : null,
          },
          view,
          rules,
          view.nowMs,
          false,
        );
  return part.phase === 'speaking'
    ? ownerAnswer(part, view, rules, view.nowMs, false)
    : NOTHING(part);
}

function ownerStep(
  part: OwnerPart,
  event: PointEvent,
  rules: PointRules,
  last: FloorView | null,
): Step {
  switch (event.type) {
    case 'read':
      return ownerRead(part, event.before, event.view, rules);
    case 'boundary':
    case 'due':
      if (part.phase === 'replying')
        return part.reply === 'preparing' && event.nowMs >= part.fallbackAtMs
          ? {
              part: { ...part, reply: 'thanks' },
              effects: [{ kind: 'drop-line' }],
            }
          : NOTHING(part);
      return part.phase === 'speaking' && last !== null
        ? ownerAnswer(part, last, rules, event.nowMs, event.type === 'boundary')
        : NOTHING(part);
    case 'answered':
      if (part.phase === 'done' && part.press?.answer === 'pending')
        return {
          part: { ...part, press: { ...part.press, answer: event.outcome } },
          effects: [],
        };
      return part.phase === 'answering' && part.answer === 'pending'
        ? { part: { ...part, answer: event.outcome }, effects: [] }
        : NOTHING(part);
    case 'speech-done': {
      // A decline already in flight is kept; anything else is decided again
      // from the last read: a point it can no longer resume after is never taken.
      const done: Extract<OwnerPart, { phase: 'done' }> = {
        role: 'owner',
        phase: 'done',
        press:
          part.phase === 'answering' && !part.granting
            ? { version: part.version, answer: part.answer }
            : part.phase === 'done'
              ? part.press
              : null,
      };
      return last === null ? NOTHING(done) : declineAfterSpeech(done, last);
    }
    case 'line-ready':
      return (part.phase === 'yielded' || part.phase === 'replying') &&
        part.reply === 'preparing'
        ? { part: { ...part, reply: 'ready' }, effects: [] }
        : NOTHING(part);
    case 'line-failed':
      // A failed reply is carried into the point, so its end says "Thank you." at once.
      if (part.phase === 'yielded' && part.reply === 'preparing')
        return { part: { ...part, reply: 'failed' }, effects: [] };
      return part.phase === 'replying' && part.reply === 'preparing'
        ? { part: { ...part, reply: 'thanks' }, effects: [] }
        : NOTHING(part);
    case 'line-said':
      return part.phase === 'replying' && part.reply !== 'preparing'
        ? {
            part: { role: 'owner', phase: 'speaking', answeredAt: null },
            effects: [],
          }
        : NOTHING(part);
  }
}

type Opponent = {
  readonly view: FloorView;
  readonly nowMs: number;
  readonly instants: readonly [number, number];
  readonly rules: PointRules;
};
const opponent = (
  part: OpponentPart,
  effects: readonly PointEffect[] = [],
): Step => ({ part, effects });
const DONE: OpponentPart = { role: 'opponent', phase: 'done' };
const mine = (rules: PointRules, id: string) =>
  id === rules.self || rules.allies.includes(id);

/** Whether this seat's offer at the instant is already in the stored Round. */
const offeredAt = (at: Opponent, i: Instant) =>
  at.view.commands.some(
    (command) =>
      command.type === 'request_floor' && command.atMs >= at.instants[i],
  );
/** Whether the seat's own offer stands now. */
const standing = (at: Opponent) =>
  at.view.interjection.phase === 'requested' &&
  at.view.interjection.requests.some(
    (offer) => offer.participantId === at.rules.self,
  );
/** Its side (or bench) already had a point accepted this speech: at most one per speech. */
const spent = (at: Opponent) =>
  at.view.points.some((point) => mine(at.rules, point.participantId));
/** Why the opponent lets an instant pass (BOTI-4), besides having no question in hand. */
const skipsInstant = (at: Opponent): boolean =>
  spent(at) ||
  // Another offer from its side stands.
  (at.view.interjection.phase === 'requested' &&
    at.view.interjection.requests.some((offer) =>
      mine(at.rules, offer.participantId),
    )) ||
  // Its cooldown runs.
  at.view.cooldowns.some(
    (one) => one.participantId === at.rules.self && one.untilMs > at.nowMs,
  ) ||
  // It is speaking, or anyone is: nobody offers while a point holds the floor.
  holderOf(at.view) !== null;
/**
 * The first instant from `from` still to come: not passed (an instant is
 * offered at most `OFFER_GRACE_MS` late) and not already offered at, so a
 * restarted seat never offers at an instant again (BOTI-5).
 */
const liveFrom = (at: Opponent, from: Instant): Instant | null =>
  ([0, 1] as const).find(
    (i) =>
      i >= from &&
      at.nowMs < at.instants[i] + OFFER_GRACE_MS &&
      !offeredAt(at, i),
  ) ?? null;
/** Lets instant `i` go; the question, in hand or on its way, is kept for the next. */
const passOn = (at: Opponent, i: Instant, ready: boolean): Step => {
  const next = i === 0 && !spent(at) ? liveFrom(at, 1) : null;
  return next === null
    ? opponent(DONE, [{ kind: 'drop-line' }])
    : opponent({ role: 'opponent', phase: 'questioning', next, ready }, [
        { kind: 'wake-at', atMs: at.instants[next] },
      ]);
};

/** The opponent with a question for instant `next`, in hand or not, at this moment. */
function question(at: Opponent, next: Instant, ready: boolean): Step {
  if (spent(at)) return opponent(DONE, [{ kind: 'drop-line' }]);
  if (offeredAt(at, next))
    return standing(at)
      ? opponent({ role: 'opponent', phase: 'offered', next })
      : passOn(at, next, ready);
  const atMs = at.instants[next];
  if (at.nowMs < atMs)
    return opponent({ role: 'opponent', phase: 'questioning', next, ready }, [
      { kind: 'wake-at', atMs },
    ]);
  // At the instant: a question not ready by then, or a skip, lets it pass.
  if (!ready || at.nowMs >= atMs + OFFER_GRACE_MS || skipsInstant(at))
    return passOn(at, next, ready);
  return opponent(
    {
      role: 'opponent',
      phase: 'offering',
      next,
      version: at.view.version,
      answer: 'pending',
    },
    [
      {
        kind: 'press',
        press: { type: 'request_floor' },
        expectedVersion: at.view.version,
      },
    ],
  );
}

/** Before its question is prepared: it starts `PREPARE_LEAD_MS` ahead of the instant. */
function waiting(at: Opponent, from: Instant): Step {
  const next = spent(at) ? null : liveFrom(at, from);
  if (next === null) return opponent(DONE);
  const prepareAtMs = at.instants[next] - PREPARE_LEAD_MS;
  return at.nowMs >= prepareAtMs
    ? opponent({ role: 'opponent', phase: 'questioning', next, ready: false }, [
        { kind: 'prepare-question' },
        { kind: 'wake-at', atMs: at.instants[next] },
      ])
    : opponent({ role: 'opponent', phase: 'waiting', next }, [
        { kind: 'wake-at', atMs: prepareAtMs },
      ]);
}

/** Once its question is said, the holder ends its own point while the Round says it holds it. */
const endOwnPoint = (at: Opponent): Step =>
  pointHolderOf(at.view) === at.rules.self
    ? opponent(
        {
          role: 'opponent',
          phase: 'ending',
          version: at.view.version,
          answer: 'pending',
        },
        [
          {
            kind: 'press',
            press: { type: 'end_interjection' },
            expectedVersion: at.view.version,
          },
        ],
      )
    : opponent(DONE, [{ kind: 'drop-line' }]);

function opponentStep(
  part: OpponentPart,
  event: PointEvent,
  rules: PointRules,
  last: FloorView | null,
): Step {
  const view = event.type === 'read' ? event.view : last;
  if (view === null) return NOTHING(part);
  const at: Opponent = {
    view,
    nowMs:
      event.type === 'boundary' || event.type === 'due'
        ? event.nowMs
        : view.nowMs,
    instants: offerInstants(
      {
        roundId: rules.roundId,
        sequence: rules.sequence,
        participantId: rules.self,
      },
      offerWindow(view, rules.policy),
    ),
    rules,
  };
  const holds =
    view.interjection.phase === 'speaking' &&
    pointHolderOf(view) === rules.self;
  switch (part.phase) {
    case 'waiting':
    case 'questioning':
    case 'offering':
    case 'offered': {
      // Granted: the question plays at once, with no generation wait. A
      // restarted holder whose question is already stored ends the point.
      if (holds) {
        const { grantedAtMs } = view.interjection;
        return rules.ownLinesEndedAtMs.some((endMs) => endMs > grantedAtMs)
          ? endOwnPoint(at)
          : opponent({ role: 'opponent', phase: 'asking' }, [{ kind: 'ask' }]);
      }
      return opponentAsks(part, event, at);
    }
    case 'asking':
      return event.type === 'line-said' || !holds
        ? endOwnPoint(at)
        : NOTHING(part);
    case 'ending':
      if (part.answer === 'pending')
        return event.type !== 'answered'
          ? NOTHING(part)
          : event.outcome === 'refused'
            ? opponent(DONE, [{ kind: 'drop-line' }])
            : opponent({ ...part, answer: event.outcome });
      // An end whose answer was lost is decided again from a fresh read; a
      // committed one moved the Round, so a read not yet past it is stale.
      return event.type !== 'read' ||
        (part.answer === 'committed' && view.version <= part.version)
        ? NOTHING(part)
        : endOwnPoint(at);
    case 'done':
      return NOTHING(part);
  }
}

/** The opponent before its point is granted: preparing, offering, its offer standing. */
function opponentAsks(
  part: Extract<
    OpponentPart,
    { phase: 'waiting' | 'questioning' | 'offering' | 'offered' }
  >,
  event: PointEvent,
  at: Opponent,
): Step {
  switch (part.phase) {
    case 'waiting':
      return waiting(at, part.next);
    case 'questioning':
      // A question that failed to prepare is asked for again for the next instant.
      return event.type === 'line-failed'
        ? part.next === 0
          ? waiting(at, 1)
          : opponent(DONE, [{ kind: 'drop-line' }])
        : question(at, part.next, part.ready || event.type === 'line-ready');
    case 'offering':
      if (part.answer === 'pending')
        return event.type === 'answered'
          ? opponent({ ...part, answer: event.outcome })
          : NOTHING(part);
      // Answered: the next read decides. Refused is final for that instant;
      // committed, stale or unknown, the stored Round says whether its offer
      // stands, and a stale one is offered again inside the instant's grace.
      if (event.type !== 'read') return NOTHING(part);
      if (part.answer === 'refused') return passOn(at, part.next, true);
      // A committed offer moved the Round: a read not yet past it is stale.
      return part.answer === 'committed' && at.view.version <= part.version
        ? NOTHING(part)
        : question(at, part.next, true);
    case 'offered':
      // Declined, withdrawn or lapsed: the question is kept for the next instant.
      return event.type === 'read' && !standing(at)
        ? passOn(at, part.next, true)
        : NOTHING(part);
  }
}

/** Pure and total: every event in every part has one answer. */
export function nextPointPart(
  part: PointPart,
  event: PointEvent,
  rules: PointRules,
  last: FloorView | null,
): Step {
  return part.role === 'owner'
    ? ownerStep(part, event, rules, last)
    : opponentStep(part, event, rules, last);
}
