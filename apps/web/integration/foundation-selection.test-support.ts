import { defaultOfferOf } from '@daisy/protocol/interjection';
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
