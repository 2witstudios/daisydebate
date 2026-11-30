import { and, eq, inArray } from 'drizzle-orm';
import { createAppError } from '@daisy/errors';
import { usageStateSchema } from '@daisy/protocol/billing';
import { lockAuthorizationActors } from './authorization';
import type { BoundedTransaction } from './bounded-transaction';
import { rounds } from './schema/rounds';
import { usageReservations } from './schema/usage-reservations';
import { advanceUsageLocked } from './usage-ledger';
import { requireAdmissionTarget } from './usage-sponsor';

/**
 * The account fence excludes every new reservation/dispatch; the Round fence
 * proves abandonment. Only use still reserved is released, so a free trial
 * use that never reached a provider is the trial again (DEC-515). A provider
 * refund or platform credit is separate. The old rows remain terminal replay
 * identities.
 */
export function createUsageRelease(input: {
  readonly run: BoundedTransaction;
}) {
  return (target: { readonly actorId: string; readonly roundId: string }) =>
    input.run(async (tx) => {
      requireAdmissionTarget(target);
      const [account] = await lockAuthorizationActors(tx, [target.actorId], {
        maxActors: 1,
      });
      if (!account?.member || account.erased)
        throw createAppError('AUTHORIZATION');
      const [round] = await tx
        .select()
        .from(rounds)
        .where(eq(rounds.id, target.roundId))
        .for('no key update');
      if (!round || round.createdByActorId !== target.actorId)
        throw createAppError('AUTHORIZATION');
      if (round.status !== 'abandoned') throw createAppError('CONFLICT');
      const rows = await tx
        .select()
        .from(usageReservations)
        .where(
          and(
            eq(usageReservations.actorId, target.actorId),
            eq(usageReservations.roundId, target.roundId),
            inArray(usageReservations.kind, ['ai_round', 'casual_ai_judge']),
          ),
        )
        .orderBy(usageReservations.kind)
        .for('update');
      let released = 0;
      for (const row of rows) {
        if (usageStateSchema.parse(row.state).kind !== 'reserved') continue;
        await advanceUsageLocked(tx, {
          ...target,
          reservationId: row.id,
          event: { kind: 'abandon' },
          authorized: true,
        });
        released += 1;
      }
      return { released };
    });
}
