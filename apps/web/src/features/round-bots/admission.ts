import { createAppError } from '@daisy/errors';
import {
  decideBotClaimActivity,
  decideBotGeneration,
  botClaimSeatAdmitted,
} from '@daisy/protocol/bot-admission';
import {
  refuseFinalSpeech,
  type BotAdmission,
} from '@daisy/db/bot-publication';

export function requireBotClaimSeat(
  ...args: Parameters<typeof botClaimSeatAdmitted>
) {
  if (!botClaimSeatAdmitted(...args)) throw createAppError('AUTHORIZATION');
}
/** Application admission runs inside the existing worker/usage transaction, never before it. */
export const botAdmission: BotAdmission = {
  async claimAdmission(session) {
    requireBotClaimSeat(session.round, session.seat);
    const segment = await session.readControl();
    const activity = decideBotClaimActivity(
      session.round,
      session.seat,
      segment,
    );
    if (activity.kind !== 'ready')
      throw createAppError(
        'CONFLICT',
        activity.kind === 'open'
          ? 'A bot does not take an open floor'
          : undefined,
      );
    await session.apply(activity.activity);
  },
  async generationAdmission(session) {
    const { request, worker } = session;
    const decision =
      request.kind === 'tts'
        ? decideBotGeneration({
            kind: 'tts',
            ...session.speechPolicy(),
            characters: request.characters,
            spoken: await session.readSpoken(),
          })
        : await (async () => {
            // A point's one line is bought beside the speech's own answer
            // (BOTI-3, BOTI-4); a restarted speech buys one continuation
            // per claim (BOTI-5). Only the reads a decision needs are made.
            const line = request.line ?? 'turn';
            const speech = worker.kind === 'speech';
            const answered =
              speech && line === 'turn' && (await session.readAnswered());
            const said =
              speech &&
              line !== 'point' &&
              !answered &&
              (await session.readSaid());
            const continued =
              speech &&
              line === 'continuation' &&
              said &&
              (await session.readContinued());
            return decideBotGeneration({
              kind: 'language',
              workerKind: worker.kind,
              model: worker.model,
              line,
              answered,
              said,
              continued,
            });
          })();
    if (decision.kind === 'unconfigured')
      throw createAppError('INFRASTRUCTURE');
    if (decision.kind === 'final') throw refuseFinalSpeech(decision.message);
    await session.apply(decision.model);
  },
};
