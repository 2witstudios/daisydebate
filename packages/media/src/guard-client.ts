import { createAppError } from '@daisy/errors';
import {
  floorGuardCredentialSchema,
  type FloorGuardCredential,
} from '@daisy/protocol/floor-guard';
import { idSchema } from '@daisy/protocol/primitives';
import type { createMediaWorkerAuthentication } from './worker-auth';
import {
  aborted,
  definiteStatus,
  readReply,
  refuse,
  unavailable,
} from './worker-response';
import { controlOrigin } from './worker-transport';

/**
 * The floor guard's signed client (LAUNCH-7): its one route, asking web for a
 * session's room credential. One attempt per call; the guard's own loop asks
 * again on its next pass.
 */
export function createFloorGuardClient(input: {
  readonly url: string;
  readonly guardId: string;
  readonly authentication: ReturnType<typeof createMediaWorkerAuthentication>;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly deadlineSignal: () => AbortSignal;
}) {
  const origin = controlOrigin(input.url);
  if (!idSchema.safeParse(input.guardId).success)
    throw createAppError('VALIDATION');
  return {
    /** `closed` tells web this session's microphones were closed in a lapse now over. */
    async credential(
      request: {
        readonly roundId: string;
        readonly sessionId: string;
        readonly closed: boolean;
      },
      caller?: AbortSignal,
    ): Promise<FloorGuardCredential> {
      if (
        !idSchema.safeParse(request.roundId).success ||
        !idSchema.safeParse(request.sessionId).success
      )
        throw createAppError('VALIDATION');
      const signal = caller
        ? AbortSignal.any([caller, input.deadlineSignal()])
        : input.deadlineSignal();
      const path = `/api/internal/media/${request.roundId}/guard`;
      const body = JSON.stringify({
        guardId: input.guardId,
        sessionId: request.sessionId,
        closed: request.closed,
      });
      const signed = input.authentication.sign({ method: 'POST', path, body });
      let response: Response;
      try {
        response = await input.fetch(`${origin}${path}`, {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          headers: {
            'content-type': 'application/json',
            'x-daisy-media-timestamp': signed.timestamp,
            'x-daisy-media-signature': signed.signature,
          },
          body,
          signal,
        });
      } catch {
        aborted(signal, caller);
        throw unavailable();
      }
      if (!response.ok && definiteStatus(response.status))
        await refuse(response, signal, caller);
      aborted(signal, caller);
      if (!response.ok) await refuse(response, signal, caller);
      const reply = floorGuardCredentialSchema.safeParse(
        await readReply(response, signal, caller),
      );
      if (!reply.success || reply.data.sessionId !== request.sessionId)
        throw unavailable();
      return reply.data;
    },
  };
}
export type FloorGuardClient = ReturnType<typeof createFloorGuardClient>;
