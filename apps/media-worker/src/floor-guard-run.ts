import { deadlineSignal, type Waits } from '@daisy/clock';
import { errorCodeOf } from '@daisy/errors';
import { isDefiniteRefusal } from '@daisy/media/worker';
import type { Logger } from '@daisy/logger';
import type { RoomGuard } from '@daisy/media/room-guard';
import {
  FLOOR_GUARD_CALL_MS,
  FLOOR_GUARD_READ_MS,
  type FloorGuardCredential,
} from '@daisy/protocol/floor-guard';
import {
  credentialIssued,
  credentialRefused,
  floorGuardStep,
  initialFloorGuard,
  publishingClosed,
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
  }) => Pick<RoomGuard, 'closePublishing'>;
  readonly waits: Waits;
  readonly logger: Pick<Logger, 'log'>;
}) {
  let state = initialFloorGuard;
  /** Sessions with a credential request in flight, and those requests. */
  const asking = new Set<string>();
  const pending = new Set<Promise<void>>();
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
        // Bounded by each LiveKit call's own deadline (FLOOR_GUARD_CALL_MS),
        // never cut short here: a close is reported only once every write it
        // sent has settled, so none lands after web reopens the floor.
        try {
          const closed = await input
            .roomGuard(effect.credential)
            .closePublishing();
          if (closed > 0) {
            state = publishingClosed(state, effect.sessionId);
            input.logger.log(
              'media.floor.closed',
              { sessionId: effect.sessionId, permissionWrites: closed },
              'The floor guard closed publishing in a room',
            );
          }
        } catch (error) {
          // A write may still have landed: web is told, and replans the floor.
          state = publishingClosed(state, effect.sessionId);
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
        // Off the pass: a slow answer from web never delays the next read,
        // so a lapse is still found on the guard's cadence.
        if (asking.has(effect.sessionId)) return;
        asking.add(effect.sessionId);
        const asked = askFor(effect).finally(() =>
          asking.delete(effect.sessionId),
        );
        pending.add(asked);
        void asked.finally(() => pending.delete(asked));
        return;
      }
    }
  };
  /** One credential request; its failure is logged, never thrown. */
  const askFor = async (
    effect: Extract<FloorGuardEffect, { kind: 'credential' }>,
  ) => {
    const askedAtMs = input.waits.nowMs();
    const bound = deadlineSignal(input.waits, FLOOR_GUARD_CALL_MS);
    try {
      const credential = await input.credential(
        {
          roundId: effect.roundId,
          sessionId: effect.sessionId,
          closed: effect.closes > 0,
        },
        bound.signal,
      );
      state = credentialIssued(state, {
        askedAtMs,
        reportedCloses: effect.closes,
        credential,
      });
    } catch (error) {
      // Only web's answer that the session ended (409) or is not this
      // Round's (404) drops the room; any other refusal keeps its credential.
      if (
        isDefiniteRefusal(error) &&
        (errorCodeOf(error, 'INTERNAL') === 'CONFLICT' ||
          errorCodeOf(error, 'INTERNAL') === 'NOT_FOUND')
      )
        state = credentialRefused(state, effect.sessionId);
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
  };
  /** The read still out, if one outlived its deadline: never two at once. */
  let reading: Promise<unknown> | null = null;
  /** One pass: read, decide, then close and ask; its closes settle before it ends. */
  const pass = async () => {
    const sentAtMs = input.waits.nowMs();
    let read: GovernanceRead | null = null;
    try {
      // A read still out from an earlier pass counts as no read: a stalled
      // database never gathers a queue of them on the worker's small pool.
      if (reading) throw new Error('A read is still out');
      const started = input.read();
      reading = started;
      void started.then(
        () => (reading = null),
        () => (reading = null),
      );
      const found = await within(input.waits, FLOOR_GUARD_READ_MS, started);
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
  };
  return {
    async tick() {
      try {
        await pass();
      } catch (error) {
        // A broken pass is still a safety loop failing: say so every time.
        try {
          input.logger.log(
            'media.floor.pass_failed',
            { errorCode: errorCodeOf(error, 'INTERNAL') },
            'A floor guard pass failed',
          );
        } catch {
          // A logger that throws must not stop the next pass.
        }
      }
    },
    /** Resolves once every credential request in flight has ended. */
    async settled() {
      await Promise.all(pending);
    },
  };
}
