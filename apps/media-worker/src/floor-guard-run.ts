import { deadlineSignal, type Waits } from '@daisy/clock';
import { errorCodeOf } from '@daisy/errors';
import type { Logger } from '@daisy/logger';
import type { RoomGuard } from '@daisy/media/room-guard';
import {
  FLOOR_GUARD_CALL_MS,
  FLOOR_GUARD_READ_MS,
  type FloorGuardCredential,
} from '@daisy/protocol/floor-guard';
import {
  credentialIssued,
  floorGuardStep,
  initialFloorGuard,
  microphonesClosed,
  type FloorGuardEffect,
  type GovernanceRead,
  type GuardedSession,
} from './floor-guard';

/** `work`, or a rejection once `ms` pass on injected time. */
async function within<T>(waits: Waits, ms: number, work: Promise<T>) {
  const bound = deadlineSignal(waits, ms);
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) =>
        bound.signal.addEventListener('abort', () =>
          reject(bound.signal.reason),
        ),
      ),
    ]);
  } finally {
    bound.clear();
  }
}

/**
 * The floor guard (LAUNCH-7.3, ADR 0943), one pass per `tick`: read web's
 * governance and the live sessions, decide (`floorGuardStep`), then close or
 * ask for credentials. A pass ends only once its closes have settled, so a
 * close never lands after the next pass has told web it may reopen.
 */
export function createFloorGuard(input: {
  /** The worker's SELECT-only read: the database clock, governance, live sessions. */
  readonly read: () => Promise<{
    readonly nowMs: number;
    readonly governedUntilMs: number | null;
    readonly sessions: readonly GuardedSession[];
  }>;
  readonly credential: (
    request: {
      readonly roundId: string;
      readonly sessionId: string;
      readonly closed: boolean;
    },
    signal: AbortSignal,
  ) => Promise<FloorGuardCredential>;
  readonly roomGuard: (credential: {
    readonly room: string;
    readonly urls: readonly string[];
    readonly token: string;
  }) => Pick<RoomGuard, 'closeMicrophones'>;
  readonly waits: Waits;
  readonly logger: Pick<Logger, 'log'>;
}) {
  let state = initialFloorGuard;
  const carryOut = async (effect: FloorGuardEffect) => {
    switch (effect.kind) {
      case 'lapsed':
        input.logger.log(
          'media.floor.lapsed',
          {
            durationMs: Math.max(0, Math.round(effect.lateMs)),
            scanned: effect.rooms,
            failed: effect.uncovered.length,
          },
          'Floor governance lapsed: closing every open microphone',
        );
        return;
      case 'restored':
        input.logger.log(
          'media.floor.restored',
          { durationMs: Math.max(0, Math.round(effect.durationMs)) },
          'Floor governance is back',
        );
        return;
      case 'close':
        try {
          const closed = await within(
            input.waits,
            2 * FLOOR_GUARD_CALL_MS,
            input.roomGuard(effect.credential).closeMicrophones(),
          );
          if (closed > 0) {
            state = microphonesClosed(state, effect.sessionId);
            input.logger.log(
              'media.floor.closed',
              { sessionId: effect.sessionId, permissionWrites: closed },
              'The floor guard closed microphones',
            );
          }
        } catch (error) {
          input.logger.log(
            'media.floor.close_failed',
            {
              sessionId: effect.sessionId,
              errorCode: errorCodeOf(error, 'INFRASTRUCTURE'),
            },
            'The floor guard could not close a room',
          );
        }
        return;
      case 'credential': {
        const askedAtMs = input.waits.nowMs();
        const bound = deadlineSignal(input.waits, FLOOR_GUARD_CALL_MS);
        try {
          const credential = await input.credential(
            {
              roundId: effect.roundId,
              sessionId: effect.sessionId,
              closed: effect.closed,
            },
            bound.signal,
          );
          state = credentialIssued(state, {
            askedAtMs,
            reportedClosed: effect.closed,
            credential,
          });
        } catch (error) {
          input.logger.log(
            'media.floor.credential_failed',
            {
              sessionId: effect.sessionId,
              errorCode: errorCodeOf(error, 'INFRASTRUCTURE'),
            },
            'The floor guard has no fresh credential for a room',
          );
        } finally {
          bound.clear();
        }
        return;
      }
    }
  };
  return {
    async tick() {
      const sentAtMs = input.waits.nowMs();
      let read: GovernanceRead | null = null;
      try {
        const found = await within(
          input.waits,
          FLOOR_GUARD_READ_MS,
          input.read(),
        );
        read = {
          sentAtMs,
          dbNowMs: found.nowMs,
          governedUntilMs: found.governedUntilMs,
          sessions: found.sessions,
        };
      } catch {
        // An unreadable database is no governance: the last estimate counts down.
      }
      const step = floorGuardStep(state, read, input.waits.nowMs());
      state = step.state;
      await Promise.all(step.effects.map(carryOut));
    },
  };
}
