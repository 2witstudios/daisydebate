import {
  FLOOR_GUARD_CREDENTIAL_MS,
  type FloorGuardCredential,
  type FloorGuardRequest,
} from '@daisy/protocol/floor-guard';
import type { FloorGovernanceStore } from '@daisy/db/stores/floor-governance';
import type { MediaNodes } from '@daisy/media';
import { createAppError } from '@daisy/errors';

/**
 * The floor guard's credential (LAUNCH-7.2, ADR 0943): room administration
 * for one live session's current vendor room, for a short time, so the media
 * worker can close that room's microphones once web's governance lapses. It
 * is never a join and never LiveKit's secret. Called only after the guard's
 * signed request is authenticated.
 */
export function createFloorGuardBroker(input: {
  readonly rooms: FloorGovernanceStore['floorGovernance'];
  readonly media: Pick<MediaNodes, 'guardToken' | 'apiUrls'>;
  readonly deadline: <T>(work: Promise<T>) => Promise<T>;
  /** How much longer this process governs, by its own last renewal. */
  readonly governedForMs: () => number;
  /**
   * The guard closed this Round's microphones in a lapse now over: ask for its
   * floor, off this request's path, so the engine reopens what it grants.
   */
  readonly resumeFloor: (roundId: string) => void;
}) {
  return {
    async credential(
      roundId: string,
      request: Pick<FloorGuardRequest, 'sessionId' | 'closed'>,
    ): Promise<FloorGuardCredential> {
      const room = await input.rooms.readGuardedRoom({
        roundId,
        sessionId: request.sessionId,
      });
      if (!room) throw createAppError('NOT_FOUND');
      // An ended session's room is gone or going; nothing is left to guard.
      if (room.ended) throw createAppError('CONFLICT', 'Media session ended');
      if (request.closed) input.resumeFloor(roundId);
      const token = await input.deadline(
        input.media.guardToken(
          room.roomName,
          FLOOR_GUARD_CREDENTIAL_MS / 1_000,
        ),
      );
      return {
        sessionId: request.sessionId,
        room: room.roomName,
        urls: [...input.media.apiUrls],
        token,
        governedForMs: input.governedForMs(),
      };
    },
  };
}
export type FloorGuardBroker = ReturnType<typeof createFloorGuardBroker>;
