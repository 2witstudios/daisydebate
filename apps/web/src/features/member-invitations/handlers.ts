import { idSchema } from '@daisy/protocol/primitives';
import {
  memberInvitationCommandSchema,
  type MemberInvitationCommand,
} from '@daisy/protocol/member-invitation';
import { createAppError } from '@daisy/errors';
import { z } from 'zod';
import { handleOperation, parseValidated, readJson } from '../../server/http';
import {
  runEvaluatedRoute,
  runMemberRoute,
  type BudgetedMemberBoundary,
  type MemberCaller,
} from '../auth/member-boundary';
import { consumeOrThrow } from '../../server/rate-limit';
import { memberInvitationLimit } from './operations';
import {
  invitationCookie,
  isInvitationToken,
  presentedInvitationDigest,
} from './link-token';

const MAX_BODY_BYTES = 1024;
const invitationIdBody = z.strictObject({ invitationId: idSchema });
const acceptRate = { windowSeconds: 60, max: 10 } as const;
const withdrawRate = { windowSeconds: 60, max: 30 } as const;

type Refused = { readonly kind: 'refused'; readonly reason: string };

/** A refusal is an answer with its closed reason; anything else stays private. */
const answer = (result: { readonly kind: string } & object): Response =>
  result.kind === 'refused'
    ? Response.json(
        { version: 1, refusal: (result as Refused).reason },
        { status: 409 },
      )
    : Response.json({ version: 1, ...result });

/**
 * The member invitation routes (LAUNCH-13): same-origin, a bounded body, a
 * budget per account. Sending and withdrawing are an admitted member's;
 * accepting is a waiting account's, so it passes the evaluated gate (signed
 * in, any participation state) and its operation decides who may accept,
 * under the account fence.
 */
export function createMemberInvitationHandlers(deps: {
  readonly boundary: BudgetedMemberBoundary;
  readonly create: (
    caller: MemberCaller,
    command: MemberInvitationCommand,
  ) => Promise<{ readonly kind: string } & object>;
  readonly withdraw: (
    caller: MemberCaller,
    invitationId: string,
  ) => Promise<'withdrawn' | 'unchanged'>;
  readonly accept: (
    caller: { readonly userId: string },
    input: {
      readonly invitationId: string;
      readonly linkDigest: string | null;
    },
  ) => Promise<{ readonly kind: string } & object>;
}) {
  return {
    /**
     * GET /invite/link?token=: the shared link. It moves the token into its
     * cookie and goes on to the clean invitation page, so this is the one
     * request that ever carries it in a URL. Nothing is decided or stored.
     */
    hold: (request: Request) =>
      handleOperation(
        deps.boundary.logger,
        request,
        'invitations.hold',
        async () => {
          const headers = new Headers({
            location: '/invite',
            'Referrer-Policy': 'no-referrer',
            'X-Robots-Tag': 'noindex',
            'Cache-Control': 'no-store',
          });
          const token = new URL(request.url).searchParams.get('token');
          if (isInvitationToken(token))
            headers.set(
              'set-cookie',
              invitationCookie(token, {
                secure: deps.boundary.origin().startsWith('https:'),
              }),
            );
          return new Response(null, { status: 303, headers });
        },
        deps.boundary.reporter,
      ),
    /** POST /api/invitations */
    create: (request: Request) =>
      runMemberRoute(
        deps.boundary,
        request,
        {
          name: 'invitations.create',
          readOnly: false,
          bucket: 'member-invitations',
          rule: memberInvitationLimit.rule,
        },
        async (caller) =>
          answer(
            await deps.create(
              caller,
              parseValidated(
                memberInvitationCommandSchema,
                await readJson(request, MAX_BODY_BYTES),
              ),
            ),
          ),
      ),
    /** POST /api/invitations/withdraw */
    withdraw: (request: Request) =>
      runMemberRoute(
        deps.boundary,
        request,
        {
          name: 'invitations.withdraw',
          readOnly: false,
          bucket: 'member-invitation-withdrawals',
          rule: withdrawRate,
        },
        async (caller) => {
          const { invitationId } = parseValidated(
            invitationIdBody,
            await readJson(request, MAX_BODY_BYTES),
          );
          return Response.json({
            version: 1,
            outcome: await deps.withdraw(caller, invitationId),
          });
        },
      ),
    /** POST /api/invitations/accept: the link, if any, comes from its cookie. */
    accept: (request: Request) =>
      runEvaluatedRoute(deps.boundary, request, {
        name: 'invitations.accept',
        readOnly: false,
        readInput: async () =>
          parseValidated(
            invitationIdBody,
            await readJson(request, MAX_BODY_BYTES),
          ),
        operation: async (value, principal) => {
          if (principal.kind !== 'user') throw createAppError('AUTHORIZATION');
          await consumeOrThrow(
            deps.boundary.limiter(),
            `member-invitation-accept:${principal.userId}`,
            acceptRate,
          );
          const { invitationId } = value as z.infer<typeof invitationIdBody>;
          return deps.accept(
            { userId: principal.userId },
            {
              invitationId,
              linkDigest: presentedInvitationDigest(
                request.headers.get('cookie'),
              ),
            },
          );
        },
        respond: (value) => answer(value as { readonly kind: string }),
      }),
  };
}
