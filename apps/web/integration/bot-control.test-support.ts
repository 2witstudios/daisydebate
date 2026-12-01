import { botAdmission } from '../src/features/round-bots/admission';
import { randomBytes } from 'node:crypto';
import { sideSeat } from '@daisy/protocol/seats';
import {
  oneOnOneDefinition,
  oneOnOneSettings,
} from '@daisy/db/reference-formats';
import {
  launchRuntimeRound,
  type withRoomRuntime,
} from './round-runtime.test-support';
import { botAdmissionForTests } from './bot-admission.test-support';
/** Real shared Room/engine launch; custom opening side controls only this test schedule. */
async function controlledSpeech(
  f: Parameters<Parameters<typeof withRoomRuntime>[0]>[0],
  openingSide: 'affirmative' | 'negative',
  interjections: (typeof oneOnOneSettings)['interjections'] = oneOnOneSettings.interjections,
) {
  const bot = await f.bot();
  let room = (
    await f.create({
      selection: {
        kind: 'custom',
        definition: {
          ...oneOnOneDefinition,
          segments: oneOnOneDefinition.segments.map((segment, index) =>
            index === 0
              ? {
                  ...segment,
                  speak: { rights: 'one', seat: sideSeat(openingSide) },
                  label: 'Opening speech',
                }
              : segment,
          ),
          seats: { ...oneOnOneDefinition.seats, judges: 0 },
        },
        config: {
          ...oneOnOneSettings,
          speechTiming: { ...oneOnOneSettings.speechTiming, countdownMs: 0 },
          interjections,
        },
        competitionType: 'casual',
      },
    })
  ).view;
  room = await f.seatBotOpponent(room, bot.actorId);
  const { roundId, operations } = await launchRuntimeRound(f, room);
  await operations.tick(roundId);
  const target = (await f.store.scanRoundBotWorkers(64)).find(
    (candidate) => candidate.roundId === roundId,
  );
  if (!target) throw Error('Expected actual idle bot control target');
  return {
    roundId,
    /** The shared Round command path, as the app composes it. */
    operations,
    claim: await f.store.claimRoundBotWorker(target),
  };
}

export const opponentSpeech = (
  f: Parameters<Parameters<typeof withRoomRuntime>[0]>[0],
) => controlledSpeech(f, 'affirmative');
export const ownSpeech = (
  f: Parameters<Parameters<typeof withRoomRuntime>[0]>[0],
) => controlledSpeech(f, 'negative');

/**
 * The bot's own opening speech in a Round taking points of information
 * (BOTI-1): offers open 10 s in, a point runs 15 s, an offer lapses after
 * 10 s. The Round's bot-interjections fact is the caller's to set.
 */
export const ownPointSpeech = (
  f: Parameters<Parameters<typeof withRoomRuntime>[0]>[0],
) =>
  controlledSpeech(f, 'negative', [
    {
      kind: 'poi',
      enabled: true,
      maxDurationMs: 15_000,
      protectedStartMs: 10_000,
      protectedEndMs: 30_000,
      requestLapseMs: 10_000,
      requestCooldownMs: 0,
    },
  ]);

/**
 * The other side's speech, where the bot is an opponent, in a Round taking
 * points of information (BOTI-4): the same policy as `ownPointSpeech`.
 */
export const opponentPointSpeech = (
  f: Parameters<Parameters<typeof withRoomRuntime>[0]>[0],
) =>
  controlledSpeech(f, 'affirmative', [
    {
      kind: 'poi',
      enabled: true,
      maxDurationMs: 15_000,
      protectedStartMs: 10_000,
      protectedEndMs: 30_000,
      requestLapseMs: 10_000,
      requestCooldownMs: 0,
    },
  ]);

export const botControlOptions = {
  ...botAdmissionForTests,
  botPublication: {
    ...botAdmission,
    accountEligible: canUseAiAllowance,
    leaseMs: 30000,
    models: { speech: 'explicit-speech', cross_ex: 'explicit-cross' },
    nextToken: () => randomBytes(32).toString('base64url'),
  },
};
import { canUseAiAllowance } from '@daisy/auth/authorization';
