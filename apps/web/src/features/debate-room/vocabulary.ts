import type {
  InterjectionKind,
  InterjectionPolicy,
} from '@daisy/protocol/interjection';
import type { RoomView } from '@daisy/protocol/room-contract';
import type { Side, SideKey } from '@daisy/protocol/seats';
import { clockDuration } from '../rooms/duration-input';
import { sideName } from './seat-names';

/**
 * One word per idea, shared by the room, the live round and the receipt:
 * full names first, codes second, never a raw enum or format id.
 */

/** "Negative constructive (NC)". */
export function speechName(segment: {
  readonly key: string;
  readonly label: string;
}): string {
  return `${segment.label} (${segment.key})`;
}

/** "negative constructive": a speech's name inside a sentence, first letter lowered. */
export function speechInSentence(name: string): string {
  return `${name.charAt(0).toLocaleLowerCase()}${name.slice(1)}`;
}

/** "Start negative constructive": the speech's name as written, first letter lowered. */
export function startSpeechLabel(name: string): string {
  return `Start ${speechInSentence(name)}`;
}

/**
 * Each kind of interjection in its own words (INTJ-14): what it is called,
 * and the words on each of its controls. The engine's commands are the same
 * for every kind; only these differ.
 */
export const interjectionWords: Readonly<
  Record<
    InterjectionKind,
    {
      /** The rule row's name: "Points of information". */
      readonly name: string;
      /** One of them inside a sentence: "point of information". */
      readonly one: string;
      /** Someone asking, as the one who answers reads it. */
      readonly asks: (who: string) => string;
      readonly request: string;
      readonly withdraw: string;
      /** The granter's button for one request, naming who asked. */
      readonly grant: (who: string) => string;
      readonly decline: string;
      /** The holder gives the floor back. */
      readonly done: string;
      /** The floor's owner, or the granter, takes it back. */
      readonly resume: string;
      /** Each control's words while its press is on its way (FAST-6). */
      readonly pending: {
        readonly request: string;
        readonly withdraw: string;
        readonly grant: string;
        readonly decline: string;
        readonly done: string;
        readonly resume: string;
      };
    }
  >
> = {
  poi: {
    name: 'Points of information',
    one: 'point of information',
    asks: (who) => `${who} offers a point of information`,
    request: 'Offer POI',
    withdraw: 'Withdraw',
    grant: (who) => `Accept ${who}`,
    decline: 'Decline',
    done: 'End POI',
    resume: 'Resume speech',
    pending: {
      request: 'Offering POI…',
      withdraw: 'Withdrawing POI…',
      grant: 'Accepting…',
      decline: 'Declining POI…',
      done: 'Ending POI…',
      resume: 'Resuming speech…',
    },
  },
  bench: {
    name: 'Bench questions',
    one: 'question from the bench',
    asks: (who) => `${who} asks a question`,
    request: 'Ask',
    withdraw: 'Withdraw',
    grant: (who) => `Take ${who}’s question`,
    decline: 'Decline',
    done: 'Done',
    resume: 'Resume argument',
    pending: {
      request: 'Asking…',
      withdraw: 'Withdrawing…',
      grant: 'Taking the question…',
      decline: 'Declining…',
      done: 'Finishing…',
      resume: 'Resuming argument…',
    },
  },
  hand: {
    name: 'Raised hands',
    one: 'raised hand',
    asks: (who) => `${who} raises a hand`,
    request: 'Raise hand',
    withdraw: 'Lower hand',
    grant: (who) => `Give floor to ${who}`,
    decline: 'Decline',
    done: 'Done',
    resume: 'Take the floor back',
    pending: {
      request: 'Raising hand…',
      withdraw: 'Lowering hand…',
      grant: 'Giving the floor…',
      decline: 'Declining…',
      done: 'Finishing…',
      resume: 'Taking the floor back…',
    },
  },
};

/** One interjection kind, as a rule row's value: Off, or how long each may take. */
export function interjectionLabel(policy: InterjectionPolicy | null): string {
  if (policy === null) return 'Off';
  const stops = policy.clock === 'stops' ? ' · the clock stops' : '';
  return `On · up to ${clockDuration(policy.maxDurationMs)} each${stops}`;
}

/**
 * Ending a speech early. A returned yield credits the unused speech time
 * back to the speaker's side's in-round prep, never past its budget, and
 * only when the round has prep time; cross-examination time never returns
 * (round-yield.ts).
 */
export function yieldLabel(
  yielding: {
    readonly allowed: boolean;
    readonly returnsTime: boolean;
  } | null,
): string {
  if (!yielding?.allowed) return 'Off';
  return yielding.returnsTime ? 'On · time back to prep' : 'On';
}

/** A draw Room's resolution before its reveal, wherever a topic is shown. */
export const drawnTopicLabel = 'Chosen by strike before the round';

export const resolutionCategoryLabel: Readonly<
  Record<'policy' | 'value' | 'fact', string>
> = { policy: 'Policy', value: 'Value', fact: 'Fact' };

/** "Policy, Value and Fact": an English list of the drawn categories. */
const listOf = (words: readonly string[]) =>
  words.length > 1
    ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
    : (words[0] ?? '');

/** A strike's settings in one line, from its public frozen shape. */
export function strikeSummary(
  draw: Extract<RoomView['config']['resolutionDraw'], { enabled: true }>,
  sides: readonly Side[],
): string {
  const source =
    draw.source.kind === 'bank'
      ? `Daisy’s ${listOf(draw.source.categories.map((c) => resolutionCategoryLabel[c]))} resolutions`
      : 'the host’s list';
  const first = sideName(sides, draw.firstStriker);
  return `${draw.drawSize} from ${source} · ${first} strikes first · ${clockDuration(draw.strikeWindowMs)} per strike`;
}

/**
 * Who struck a drawn resolution, from the viewer's seat: you, your teammate
 * on a two-person side, or the other side by name.
 */
export function strikeLabel(
  strike: {
    readonly kind: 'debater' | 'timeout' | 'automatic';
    readonly side: SideKey;
    readonly byViewer: boolean;
  },
  viewerSide: SideKey | null,
  nameOf: (side: SideKey) => string,
): string {
  const ourSide = strike.side === viewerSide;
  if (strike.kind === 'timeout')
    return ourSide
      ? 'Daisy struck this for you · time ran out'
      : `Daisy struck this for ${nameOf(strike.side)} · time ran out`;
  if (strike.byViewer) return 'You struck this';
  return ourSide
    ? 'Your teammate struck this'
    : `${nameOf(strike.side)} struck this`;
}

const FIVE_MINUTES = 300_000;

/** "about 45 min": speeches, their countdowns and every side's prep, to five minutes. */
export function roundLength({
  speechesMs,
  countdownMs,
  prepPerSideMs,
  sideCount,
  preRoundPrepMs = 0,
}: {
  readonly speechesMs: readonly number[];
  readonly countdownMs: number;
  readonly prepPerSideMs: number | null;
  /** How many sides spend in-round prep. */
  readonly sideCount: number;
  readonly preRoundPrepMs?: number;
}): string {
  const total =
    speechesMs.reduce((sum, ms) => sum + ms + countdownMs, 0) +
    sideCount * (prepPerSideMs ?? 0) +
    preRoundPrepMs;
  const rounded = Math.max(
    FIVE_MINUTES,
    Math.round(total / FIVE_MINUTES) * FIVE_MINUTES,
  );
  return `about ${rounded / 60000} min`;
}

/** A round's rules as label/value rows: m:ss, Off, never a raw value. */
export function ruleRows(rules: {
  readonly preRoundPrepMs: number | null;
  readonly prepPerSideMs: number | null;
  readonly countdownMs: number;
  readonly interjections: readonly InterjectionPolicy[];
  readonly yielding: {
    readonly allowed: boolean;
    readonly returnsTime: boolean;
  } | null;
}): readonly (readonly [string, string])[] {
  const policyOf = (kind: InterjectionKind) =>
    rules.interjections.find((policy) => policy.kind === kind) ?? null;
  const poi = policyOf('poi');
  return [
    [
      'Prep before the round',
      rules.preRoundPrepMs === null
        ? 'Off'
        : clockDuration(rules.preRoundPrepMs),
    ],
    [
      'Prep time',
      rules.prepPerSideMs === null
        ? 'Off'
        : `${clockDuration(rules.prepPerSideMs)} per side`,
    ],
    ['Countdown before each speech', clockDuration(rules.countdownMs)],
    // Points of information always show, on or off; the other kinds only where taken.
    [interjectionWords.poi.name, interjectionLabel(poi)],
    ...(poi !== null
      ? [
          [
            'Protected time in each speech',
            `First ${clockDuration(poi.protectedStartMs)} and last ${clockDuration(poi.protectedEndMs)}`,
          ] as const,
        ]
      : []),
    ...(['bench', 'hand'] as const).flatMap((kind) => {
      const policy = policyOf(kind);
      return policy === null
        ? []
        : [[interjectionWords[kind].name, interjectionLabel(policy)] as const];
    }),
    ['Ending a speech early', yieldLabel(rules.yielding)],
  ];
}

/** The league browser's groups (FMT-3). */
export const formatFamilyLabel = {
  policy: 'Policy',
  value: 'Value',
  parli: 'Parli',
  other: 'Other formats',
} as const;
