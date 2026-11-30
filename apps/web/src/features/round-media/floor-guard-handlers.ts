import type { Logger } from '@daisy/logger';
import type { ErrorReporter } from '@daisy/observability';
import type { createMediaWorkerAuthentication } from '@daisy/media/internal';
import { createAppError } from '@daisy/errors';
import {
  floorGuardCredentialSchema,
  floorGuardRequestSchema,
} from '@daisy/protocol/floor-guard';
import { handleOperation, parseValidated, readBytes } from '../../server/http';
import type { FloorGuardBroker } from './floor-guard-credential';

/**
 * The floor guard's one signed route (LAUNCH-7.2). Its principal comes from
 * the signature alone; no member session or browser body reaches it.
 */
export function createFloorGuardHandlers(input: {
  readonly logger: Logger;
  readonly reporter: ErrorReporter;
  readonly authentication: () => ReturnType<
    typeof createMediaWorkerAuthentication
  >;
  readonly broker: () => FloorGuardBroker;
}) {
  return {
    handle: (request: Request) =>
      handleOperation(
        input.logger,
        request,
        'media.floor_guard',
        async () => {
          const bytes = await readBytes(request, 4 * 1024);
          let body: string;
          try {
            body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          } catch {
            throw createAppError('VALIDATION');
          }
          const url = new URL(request.url);
          const principal = input.authentication().verifyGuard({
            method: request.method,
            path: `${url.pathname}${url.search}`,
            body,
            timestamp: request.headers.get('x-daisy-media-timestamp') ?? '',
            signature: request.headers.get('x-daisy-media-signature') ?? '',
          });
          const guard = parseValidated(
            floorGuardRequestSchema,
            JSON.parse(body),
          );
          if (guard.guardId !== principal.guardId)
            throw createAppError('AUTHORIZATION');
          const credential = await input
            .broker()
            .credential(principal.roundId, guard);
          if (guard.closed)
            input.logger.log(
              'round.media.floor_resumed',
              { sessionId: guard.sessionId },
              'The floor guard closed microphones in a lapse now over',
            );
          return Response.json(floorGuardCredentialSchema.parse(credential));
        },
        input.reporter,
      ),
  };
}
