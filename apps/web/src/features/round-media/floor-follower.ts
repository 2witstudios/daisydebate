import type { Logger } from '@daisy/logger';
import { recoveryFailureFields } from './recovery-failure';

/**
 * What a committed Round command tells media (FAST-1): follow the floor now,
 * off the command's path. A failure is logged here, and the recovery tick still
 * moves that floor. Once media stops, nothing new starts, and `settled`
 * resolves when every floor pass a commit started has ended.
 */
export function createFloorFollower(input: {
  readonly floorMoved: (roundId: string) => Promise<unknown>;
  readonly logger: Pick<Logger, 'log'>;
  readonly stopped: () => boolean;
}) {
  const following = new Set<Promise<void>>();
  return {
    follow(roundId: string) {
      if (input.stopped()) return;
      const followed: Promise<void> = Promise.resolve()
        .then(() => input.floorMoved(roundId))
        .then(
          () => undefined,
          (error: unknown) =>
            input.logger.log(
              'round.media.floor_request_failed',
              { roundId, ...recoveryFailureFields(error) },
              'A committed floor waits for the recovery tick',
            ),
        )
        .finally(() => following.delete(followed));
      following.add(followed);
    },
    /** Resolves once every floor pass a commit started has ended. */
    async settled() {
      await Promise.all(following);
    },
  };
}
