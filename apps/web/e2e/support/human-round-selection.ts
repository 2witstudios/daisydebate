import {
  defaultOfferOf,
  defaultSettingFor,
} from '@daisy/protocol/interjection';
import {
  foundationDefinition,
  oneOnOneDefinition,
  oneOnOneSettings,
} from '@daisy/db/reference-formats';
import { foundationProofConfig } from '../../integration/foundation-selection.test-support';
import { affirmativeSide, sideSeat } from '@daisy/protocol/seats';
import { type FormatDefinition } from '@daisy/protocol/format';
import { type RoomConfig } from '@daisy/protocol/room';

export type ProofChoice = {
  readonly definition: FormatDefinition;
  readonly preset: { readonly config: RoomConfig };
  readonly segmentDurationOverrides?: Readonly<Record<string, number>>;
  /** Proofs of the debate's own clock leave prep off, unless they are about prep. */
  readonly inRoundPrep?: {
    readonly enabled: true;
    readonly budgetMsPerSide: number;
  };
};

/**
 * The two-speech proof format the browser journeys run. It is not in the
 * picker's catalog (FMT-1), so journeys post it as a custom format.
 */
export const foundationChoice: ProofChoice = {
  definition: foundationDefinition,
  preset: { config: foundationProofConfig },
};

/**
 * The proof format with a third speech, for a journey that needs the floor to
 * come back: in two speeches, ending the second finishes the Round.
 */
export const floorReturnsChoice: ProofChoice = {
  ...foundationChoice,
  definition: {
    ...foundationDefinition,
    segments: [
      ...foundationDefinition.segments,
      {
        key: 'AR',
        label: 'Affirmative rebuttal',
        type: 'speech',
        speak: { rights: 'one', seat: sideSeat(affirmativeSide) },
        defaultDurationMs: 240_000,
      },
    ],
    configurable: {
      ...foundationDefinition.configurable,
      timing: {
        ...foundationDefinition.configurable.timing,
        segmentDurationMs: {
          ...foundationDefinition.configurable.timing.segmentDurationMs,
          AR: { min: 60_000, max: 600_000 },
        },
      },
    },
  },
};

/**
 * The proof format taking points of information at their shortest legal
 * timing, so a journey sees a whole point in seconds: offers open 10 s into
 * the two-minute constructive and close 30 s before its end; a point runs 5 s,
 * an unanswered offer lapses after 5 s, and no cooldown follows (INTX-14).
 */
export const pointsOfInformationChoice: ProofChoice = {
  definition: {
    ...foundationDefinition,
    configurable: {
      ...foundationDefinition.configurable,
      interaction: {
        ...foundationDefinition.configurable.interaction,
        interjections: [defaultOfferOf('poi', foundationDefinition)],
      },
    },
  },
  preset: {
    config: {
      ...foundationChoice.preset.config,
      interjections: [
        {
          kind: 'poi',
          enabled: true,
          maxDurationMs: 5_000,
          protectedStartMs: 10_000,
          protectedEndMs: 30_000,
          requestLapseMs: 5_000,
          requestCooldownMs: 0,
        },
      ],
    },
  },
  segmentDurationOverrides: { AC: 120_000 },
};

/**
 * Points of information against a bot (BOTI-3, BOTI-4): both speeches at
 * their shortest, one minute, offers open from the first second until 20 s
 * before the end, a point runs at most 10 s, an unanswered offer lapses
 * after 10 s, and no cooldown follows. A bot opponent's two offer instants
 * fall 8–16 s and 24–32 s into the human's speech; a bot speaker accepts
 * with at least 10 s of the window left.
 */
export const botPointsChoice: ProofChoice = {
  ...pointsOfInformationChoice,
  preset: {
    config: {
      ...foundationChoice.preset.config,
      interjections: [
        {
          kind: 'poi',
          enabled: true,
          maxDurationMs: 10_000,
          protectedStartMs: 0,
          protectedEndMs: 20_000,
          requestLapseMs: 10_000,
          requestCooldownMs: 0,
        },
      ],
    },
  },
  segmentDurationOverrides: { AC: 60_000, NC: 60_000 },
};

/**
 * The proof format with a moot bench (INTJ-9): its judges ask during any
 * speech, granted at once, for at most 10 s, the clock running, so a journey
 * sees a whole question in seconds.
 */
export const benchQuestionsChoice: ProofChoice = {
  definition: {
    ...foundationDefinition,
    configurable: {
      ...foundationDefinition.configurable,
      interaction: {
        ...foundationDefinition.configurable.interaction,
        interjections: [defaultOfferOf('bench', foundationDefinition)],
      },
    },
  },
  preset: {
    config: {
      ...foundationChoice.preset.config,
      interjections: [
        {
          kind: 'bench',
          enabled: true,
          maxDurationMs: 10_000,
          protectedStartMs: 0,
          protectedEndMs: 0,
          requestLapseMs: null,
          requestCooldownMs: 0,
        },
      ],
    },
  },
  segmentDurationOverrides: { AC: 120_000 },
};

const handOffer = defaultOfferOf('hand', foundationDefinition);

/**
 * The proof format with a moderator answering raised hands (INTJ-10): a judge
 * raises a hand during any segment and only the moderator gives the floor, at
 * Daisy's defaults (60 s a hand, a 30 s lapse, a 10 s cooldown, the clock
 * running). The Room seats one judge beside the moderator.
 */
export const raisedHandsChoice: ProofChoice = {
  definition: {
    ...foundationDefinition,
    seats: { ...foundationDefinition.seats, moderators: 1 },
    configurable: {
      ...foundationDefinition.configurable,
      interaction: {
        ...foundationDefinition.configurable.interaction,
        interjections: [handOffer],
      },
    },
  },
  preset: {
    config: {
      ...foundationChoice.preset.config,
      interjections: [defaultSettingFor(handOffer)],
    },
  },
  segmentDurationOverrides: { AC: 120_000 },
};

/**
 * The catalog's one-on-one, its speeches and its countdown, unjudged and with no prep so a
 * journey can play it out. Cross-examination has no floor to yield, so it runs its shortest
 * allowed clock.
 */
export const oneOnOneChoice: ProofChoice = {
  definition: oneOnOneDefinition,
  preset: { config: oneOnOneSettings },
  segmentDurationOverrides: { CX1: 30_000, CX2: 30_000 },
};

export const humanRoundSelection = (
  choice: ProofChoice,
  judgeSeats: 0 | 1 | 2,
  countdownMs = 0,
) => ({
  kind: 'custom',
  competitionType: 'casual',
  definition: {
    ...choice.definition,
    seats: { ...choice.definition.seats, judges: judgeSeats },
    configurable: {
      ...choice.definition.configurable,
      interaction: {
        ...choice.definition.configurable.interaction,
        yield: {
          enabledChoices: [true, false],
          returnsTimeChoices: [true, false],
        },
      },
    },
  },
  config: {
    ...choice.preset.config,
    preRoundPrep: { enabled: false },
    resolutionDraw: { enabled: false },
    inRoundPrep: choice.inRoundPrep ?? { enabled: false },
    speechTiming: {
      countdownMs,
      segmentDurationOverrides: choice.segmentDurationOverrides ?? {},
    },
    yielding: { allowed: true, returnsTime: false },
  },
});
