import {
  defaultOfferOf,
  defaultSettingFor,
} from '@daisy/protocol/interjection';
import { foundationDefinition } from '@daisy/db/reference-formats';
import { plainRoomConfig } from '@daisy/protocol/testing';

/**
 * The proof format's room config in browser and integration suites: no prep
 * and no countdown, so a suite runs the two speeches and nothing else.
 */
export const foundationProofConfig = plainRoomConfig;

/** The proof format as a custom selection: unjudged, two speeches, never listed in the picker. */
export const foundationSelection = {
  kind: 'custom',
  definition: foundationDefinition,
  config: foundationProofConfig,
  competitionType: 'casual',
} as const;

/**
 * The proof format taking points of information: offers open 10 s into a
 * speech, a point runs 5 s, an unanswered offer lapses after 5 s, and an
 * offerer may offer again at once.
 */
export const pointsOfInformationSelection = {
  kind: 'custom',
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
  config: {
    ...foundationProofConfig,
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
  competitionType: 'casual',
} as const;

const handOffer = defaultOfferOf('hand', foundationDefinition);

/**
 * The proof format taking raised hands at Daisy's defaults (INTJ-10): three
 * seated judges may each raise a hand in any segment, and the moderator
 * alone gives the floor, for 60 s, with a 30 s lapse and a 10 s cooldown.
 */
export const raisedHandsSelection = {
  kind: 'custom',
  definition: {
    ...foundationDefinition,
    seats: { ...foundationDefinition.seats, judges: 3, moderators: 1 },
    configurable: {
      ...foundationDefinition.configurable,
      interaction: {
        ...foundationDefinition.configurable.interaction,
        interjections: [handOffer],
      },
    },
  },
  config: {
    ...foundationProofConfig,
    interjections: [defaultSettingFor(handOffer)],
  },
  competitionType: 'casual',
} as const;
