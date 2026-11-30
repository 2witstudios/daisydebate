import { identify } from './identity';
import { awaitsApproval } from '@daisy/auth';
import type { OperationName } from '../../server/operation-names';
import type { ClaimedIdentity, Identity } from '@daisy/auth';
import type { AuthorizationPrincipal } from '@daisy/auth/authorization';
import type { Logger } from '@daisy/logger';
import type { ErrorReporter } from '@daisy/observability';
import { createAppError } from '@daisy/errors';
import type { RefusalReason } from '@daisy/protocol/refusal-reason';
import type { App } from '../../server/app';
import {
  handleOperation,
  refusalResponse,
  requireSameOrigin,
  requireSameOriginRead,
  requireSignedIn,
} from '../../server/http';
import {
  consumeOrThrow,
  type RateLimiter,
  type RateRule,
} from '../../server/rate-limit';

export type MemberBoundary = {
  readonly logger: Logger;
  /** ADR 0037: where a 5xx from a member operation's raw error goes, scrubbed. */
  readonly reporter: ErrorReporter;
  readonly origin: () => string;
  readonly identify: (request: Request) => Promise<Identity>;
};
/** The boundary of a route that spends the member's own budget. */
export type BudgetedMemberBoundary = MemberBoundary & {
  readonly limiter: () => RateLimiter;
};
export type MemberCaller = {
  readonly userId: string;
  readonly actorId: string;
};
type Route = {
  readonly name: OperationName;
  readonly readOnly: boolean;
  /** The evaluator decides, so an account that may only withdraw reaches it too (ADR 0075). */
  readonly evaluatorDecides?: boolean;
  /**
   * An account waiting for approval may use this route too, never a paused,
   * age-unknown or restricted one: an organizer's own club and its billing
   * (ADR 0974).
   */
  readonly admitsWaiting?: boolean;
};
type RouteContext = {
  readonly requestId: string;
  readonly logger: Logger;
};

/** An identity whose principal the evaluator decides for, keeping only its withdrawals (ADR 0075). */
export const evaluatedIdentity = (
  identity: Identity,
): identity is ClaimedIdentity =>
  identity.state === 'member' ||
  identity.state === 'waitlisted' ||
  identity.state === 'restricted';

/**
 * Every signed-in route's gates, in ADR 0020's order: same origin, session,
 * who may pass, then the work.
 *
 * The actor is read once a request, by identity resolution, and never again
 * here: a route's actor is what that read returned, and a write under the
 * account fence checks it again there. A missing actor resolves `unavailable`,
 * so it answers as an outage before any route runs.
 */
function runGated(
  boundary: MemberBoundary,
  request: Request,
  route: Route,
  work: (identity: ClaimedIdentity, context: RouteContext) => Promise<Response>,
) {
  return handleOperation(
    boundary.logger,
    request,
    route.name,
    async (requestId, logger) => {
      if (route.readOnly) requireSameOriginRead(request, boundary.origin());
      else requireSameOrigin(request, boundary.origin());
      const identity = requireSignedIn(await boundary.identify(request));
      if (
        !evaluatedIdentity(identity) ||
        (identity.state !== 'member' &&
          !route.evaluatorDecides &&
          !(route.admitsWaiting && awaitsApproval(identity)))
      )
        throw createAppError('AUTHORIZATION');
      return work(identity, { requestId, logger });
    },
    boundary.reporter,
  );
}

/**
 * A route that acts as the member's actor at once, spending the feature's own
 * budget; the member's id completes the key.
 */
export function runMemberRoute(
  boundary: BudgetedMemberBoundary,
  request: Request,
  route: Route & {
    readonly bucket: string;
    readonly rule: RateRule;
    /** Refuses what cannot proceed before it spends the member's budget. */
    readonly beforeBudget?: () => void;
  },
  action: (caller: MemberCaller, context: RouteContext) => Promise<Response>,
) {
  return runGated(boundary, request, route, async (identity, context) => {
    route.beforeBudget?.();
    const { userId, actorId } = identity.principal;
    await consumeOrThrow(
      boundary.limiter(),
      `${route.bucket}:${userId}`,
      route.rule,
    );
    return action({ userId, actorId }, context);
  });
}

/**
 * A route whose operation takes the principal to its evaluator, the sole
 * decision, and spends any budget itself: messaging, friends and presence.
 */
export function runEvaluatedRoute(
  boundary: MemberBoundary,
  request: Request,
  input: Omit<Route, 'evaluatorDecides'> & {
    readonly readInput: () => Promise<unknown>;
    readonly operation: (
      value: unknown,
      principal: AuthorizationPrincipal,
    ) => Promise<unknown>;
    readonly headers?: HeadersInit;
    readonly respond?: (value: unknown) => Response;
    /** The closed words a refusal answers by name rather than by code alone. */
    readonly refusals?: readonly RefusalReason[];
  },
) {
  return runGated(
    boundary,
    request,
    { ...input, evaluatorDecides: true },
    async (identity, { requestId }) => {
      let value: unknown;
      try {
        value = await input.operation(
          await input.readInput(),
          identity.principal,
        );
      } catch (error) {
        const refused = input.refusals
          ? refusalResponse(error, requestId, input.refusals)
          : null;
        if (refused) return refused;
        throw error;
      }
      return input.respond
        ? input.respond(value)
        : Response.json(value, { headers: input.headers ?? {} });
    },
  );
}

/** App-bound identity and budget, injected at the HTTP edge of each member route. */
export function memberHttpBoundary(app: App): BudgetedMemberBoundary {
  return {
    logger: app.logger,
    reporter: app.reporter,
    origin: () => app.auth().config.PUBLIC_APP_URL,
    identify: (request) => identify(app.auth(), request.headers),
    limiter: () => app.limiter,
  };
}
