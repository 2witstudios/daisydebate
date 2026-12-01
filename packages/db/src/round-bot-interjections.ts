import { eq } from 'drizzle-orm';
import { createAppError } from '@daisy/errors';
import type { RoomMutationOutcome } from '@daisy/protocol/room-contract';
import { lockAuthorizationActors } from './authorization';
import { decideFlagAdmission, type ReleaseAdmission } from './flags';
import { rounds } from './schema/rounds';
import type { Tx } from './tx';

type Mutation = Extract<RoomMutationOutcome, { ok: true }>['mutation'];

/**
 * Whether a Start round gives bots anything to interject in: it freezes a
 * cast that seats a bot debater, under rules that take an interjection.
 */
const botsCouldInterject = (mutation: Mutation): boolean =>
  mutation.freeze &&
  mutation.seatsBotDebater &&
  mutation.state.rules.interaction.interjections.length > 0;

/**
 * Start round's freeze records whether bots interject in this Round
 * (BOTI-6): the trusted `bot-interjections` closure, decided for the charged
 * host's account in the freezing transaction, after the account fence and
 * under the Flags lock with a post-lock snapshot, exactly as an admission
 * (ADR 0118). Unlike `bot-debates` it never refuses the launch: off, the
 * Round runs with bots that do not interject. Nothing after the freeze reads
 * the flag (ADR 0921 §6); the Round's `bot_interjections` is the fact.
 *
 * Called after the bot reservation, which has already fenced this account
 * and taken the Flags lock, so it acquires nothing new out of order.
 */
export async function recordBotInterjections(
  tx: Tx,
  mutation: Mutation,
  target: { readonly hostActorId: string; readonly roundId: string },
  release: ReleaseAdmission,
): Promise<boolean> {
  if (!botsCouldInterject(mutation)) return false;
  const [account] = await lockAuthorizationActors(tx, [target.hostActorId], {
    maxActors: 1,
  });
  if (!account) throw createAppError('AUTHORIZATION');
  const { admitted } = await decideFlagAdmission(tx, account.userId, release);
  if (admitted)
    await tx
      .update(rounds)
      .set({ botInterjections: true })
      .where(eq(rounds.id, target.roundId));
  return admitted;
}
