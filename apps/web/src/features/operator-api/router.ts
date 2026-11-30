import type { MemberInvitationStore } from '@daisy/db/stores/member-invitations';
import {
  memberInvitationSummarySchema,
  type MemberInvitationSummary,
} from '@daisy/protocol/member-invitation';
import type { BetaAccessStore } from '@daisy/db/stores/beta-access';
import type { OperatorAccountsStore } from '@daisy/db/stores/operator-accounts';
import type { BusinessOverviewStore } from '@daisy/db/stores/business-overview';
import type { BillingMode } from '@daisy/protocol/billing-mode';
import type { FlagsStore } from '@daisy/db/stores/flags';
import type { ReportsStore } from '@daisy/db/stores/reports';
import type { ModerationStore } from '@daisy/db/stores/moderation';
import { sha3Hex } from '@daisy/digest';
import { runBetaAccessCommand } from './beta-access-command';
import { runPreapprovalCommand } from './preapproval-command';
import { mayReadOperatorCommand } from './command-access';
import {
  authorize,
  type AuthorizationCapability,
  type AuthorizationPrincipal,
} from '@daisy/auth/authorization';
import {
  preapprovalCommandSchema,
  preapprovalPageSchema,
  preapprovalQuerySchema,
} from '@daisy/protocol/beta-preapproval';
import { businessOverviewQuerySchema } from '@daisy/protocol/business-overview';
import { verifyOperatorRequest } from '@daisy/auth/operator-signature';
import { createAppError, isAppError, type ErrorCode } from '@daisy/errors';
import type { Logger } from '@daisy/logger';
import type { ErrorReporter } from '@daisy/observability';
import { restrictionRules } from '../moderation/restriction-rules';
import { REPORT_EVIDENCE_RETENTION_MS } from '../reports/operations';
import { boundedBody, json, refusal, transportRefusal } from './http';
import { changeFlag } from './flags';
import type { ProfilePhotoObjects } from '../profile/photo/ports';
import {
  contentModerationRoute,
  type ContentModerationStore,
} from './content-moderation';
import {
  betaAccessCommandSchema,
  matchOperatorRoutePolicy,
  moderationLiftCommandSchema,
  operatorReportsPageSchema,
  operatorReportsQuerySchema,
  operatorRestrictionsCursorSchema,
  operatorRestrictionsQuerySchema,
  operatorRestrictionsSchema,
  reportResolveCommandSchema,
  operatorAccountsCursorSchema,
  operatorAccountsPageSchema,
  operatorAccountsQuerySchema,
  operatorLimits,
  type OperatorAccountsPage,
  type OperatorCommandState,
  type MatchedOperatorRoutePolicy,
} from '@daisy/protocol/operator';

/**
 * The admin service's configured scope (ADR 0079): every verified key
 * belongs to it, and these are all it may ever ask. Never read from a
 * request.
 */
const operatorService = {
  serviceId: 'daisy-admin',
  capabilities: [
    'beta.preapproval.read',
    'beta.preapproval.update',
    'account.collection.read',
    'flag.state.update',
    'flag.override.update',
    'flag.command.read',
    'account.beta_access.update',
    'content_report.queue.read',
    'content_report.resolve',
    'broadcast.stop',
    'broadcast.chat_slow_mode.update',
    'recording.takedown',
    'recording.restore',
    'recording.remove',
    'recording.legal_remove',
    'recording.rebuild',
    'recording.rebuildable.read',
    'chat_message.remove',
    'profile_photo.review.read',
    'profile_photo.review',
    'profile_photo.remove',
    'profile_text.remove',
    'account.audience_ban.update',
    'report.collection.read',
    'report.resolve',
    'moderation.collection.read',
    'moderation.lift',
    'business.overview.read',
  ] as const satisfies readonly AuthorizationCapability[],
};

type Store = Pick<
  BetaAccessStore,
  'listBetaPreapprovals' | 'preapprovalCommand'
> &
  Pick<
    OperatorAccountsStore,
    'listOperatorAccounts' | 'betaAccessCommand' | 'readOperatorCommand'
  > &
  Pick<FlagsStore, 'flagCommand'> &
  Pick<ReportsStore, 'listOperatorReports' | 'resolveReport'> &
  Pick<ModerationStore, 'listOperatorRestrictions' | 'liftModeration'> &
  Pick<MemberInvitationStore, 'memberInvitationSummary'> &
  Pick<BusinessOverviewStore, 'readBusinessOverview'>;

export type OperatorApiDependencies = {
  readonly audience: string;
  readonly keys: ReadonlyMap<string, Uint8Array>;
  readonly nowMs: () => number;
  /** True once per service, key and nonce; throws when Redis is down. */
  readonly admitNonce: (input: {
    readonly serviceId: string;
    readonly keyId: string;
    readonly nonce: string;
    readonly ttlSeconds: number;
  }) => Promise<boolean>;
  readonly store: Store;
  /**
   * The Stripe mode this deployment bills in: the business overview counts
   * money in it alone, so test checkouts never reach live revenue.
   */
  readonly billingMode: BillingMode;
  readonly contentModeration: ContentModerationStore;
  /** The private profile photo bucket, or null when none is configured. */
  readonly profilePhotos: ProfilePhotoObjects | null;
  readonly nextId: () => string;
  readonly logger: Pick<Logger, 'log'>;
  /**
   * ADR 0037: only the scrubbed reporter sees an unexpected raw error.
   * Required, so the composition root chooses it (ISSUE-681).
   */
  readonly reporter: ErrorReporter;
};

const cursorOf = (value: string | undefined) => {
  if (value === undefined) return null;
  try {
    return operatorAccountsCursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
    );
  } catch {
    throw createAppError('VALIDATION');
  }
};

const encodeCursor = (cursor: object) =>
  Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');

/**
 * The private operator router (ADR 0079). Order: route, bounds, grammar,
 * key, signature and skew (all in the verifier), then nonce admission,
 * then the evaluator, then the handler. Nothing durable happens before the
 * request is authenticated, and no failure says which check refused it.
 */
export function createOperatorApi(deps: OperatorApiDependencies) {
  const refuse = (cause: string, code: ErrorCode) => {
    deps.logger.log(
      'operator.request.refused',
      { operation: 'operator.request', errorCode: code, cause },
      'Operator request refused',
    );
    return refusal(code);
  };
  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const match = matchOperatorRoutePolicy(request.method, url.pathname);
    if (!match) return refusal('NOT_FOUND');
    const malformed = transportRefusal(request);
    if (malformed) return refuse(malformed, 'VALIDATION');
    let body: Uint8Array;
    try {
      body = await boundedBody(request);
    } catch {
      return refuse('bounds', 'PAYLOAD_TOO_LARGE');
    }
    const verified = verifyOperatorRequest({
      audience: deps.audience,
      method: request.method,
      path: url.pathname,
      query: [...url.searchParams.entries()],
      headers: [...request.headers.entries()],
      body,
      keys: deps.keys,
      nowMs: deps.nowMs(),
    });
    if (!verified.ok) return refuse(verified.reason, 'AUTHENTICATION');
    const replay = await nonceRefusal(deps, verified);
    if (replay) return refuse(replay.cause, replay.code);
    const principal: AuthorizationPrincipal = {
      kind: 'operator_service',
      serviceId: operatorService.serviceId,
      keyId: verified.keyId,
      operatorRef: verified.operatorRef,
      capabilities: operatorService.capabilities,
    };
    try {
      return json(
        200,
        await dispatch(deps, principal, match, url, {
          body,
          signedAtMs: verified.timestampMs,
        }),
      );
    } catch (error) {
      if (isAppError(error)) return refuse('handler', error.code);
      // An unexpected failure is a defect, not a refusal (ISSUE-681).
      deps.reporter.capture(error, {
        requestId: deps.nextId(),
        route: `operator.${match.endpoint.route}`,
        errorCode: 'INTERNAL',
      });
      return refuse('handler', 'INTERNAL');
    }
  };
}

/** Admits the nonce once; a replay or an unreachable nonce store refuses. */
async function nonceRefusal(
  deps: OperatorApiDependencies,
  verified: { readonly keyId: string; readonly nonce: string },
): Promise<{ cause: string; code: ErrorCode } | null> {
  try {
    const fresh = await deps.admitNonce({
      serviceId: operatorService.serviceId,
      keyId: verified.keyId,
      nonce: verified.nonce,
      ttlSeconds: operatorLimits.nonceTtlSeconds,
    });
    return fresh ? null : { cause: 'replay', code: 'AUTHENTICATION' };
  } catch {
    return { cause: 'nonce-store', code: 'INFRASTRUCTURE' };
  }
}

function dispatch(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  match: MatchedOperatorRoutePolicy,
  url: URL,
  request: { readonly body: Uint8Array; readonly signedAtMs: number },
): Promise<unknown> {
  if (match.group === 'content-moderation') {
    return contentModerationRoute(
      {
        store: deps.contentModeration,
        profilePhotos: deps.profilePhotos,
        nowMs: deps.nowMs,
        logger: deps.logger,
      },
      principal,
      match.endpoint,
      url,
      request,
    );
  }
  const route = match.endpoint;
  switch (route.route) {
    case 'setFlagState':
    case 'setFlagOverride':
      return changeFlag(deps, principal, route.route, route.id, request);
    case 'listPreapprovals':
      return listPreapprovals(deps, principal, url);
    case 'updatePreapproval':
      return updatePreapproval(deps, principal, request);
    case 'listAccounts':
      return listAccounts(deps, principal, url);
    case 'readInvitationSummary':
      return readInvitationSummary(deps, principal);
    case 'setBetaAccess':
      return setBetaAccess(deps, principal, route.id, request);
    case 'listReports':
      return listReports(deps, principal, url);
    case 'resolveReport':
      return resolveReport(deps, principal, route.id, request);
    case 'listRestrictions':
      return listRestrictions(deps, principal, url);
    case 'liftModeration':
      return liftModeration(deps, principal, route.id, request);
    case 'readBusinessOverview':
      return readBusinessOverview(deps, principal, url);
    case 'readCommand':
      return readCommand(deps, principal, route.id);
  }
}

function requireCapability(
  principal: AuthorizationPrincipal,
  capability: AuthorizationCapability,
  account: Parameters<typeof authorize>[0]['context']['account'] = null,
) {
  const decision = authorize({
    principal,
    capability,
    resource:
      capability === 'account.beta_access.update'
        ? { kind: 'account' }
        : { kind: 'account_collection' },
    context: { account },
  });
  return decision.allow;
}

/**
 * The owner's member invitation counts (LAUNCH-13.6): sent, accepted and
 * reached a first Round. Counts about accounts, read under the account
 * collection capability; no address, name or id leaves.
 */
async function readInvitationSummary(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
): Promise<MemberInvitationSummary> {
  if (!requireCapability(principal, 'account.collection.read'))
    throw createAppError('AUTHORIZATION');
  return memberInvitationSummarySchema.parse(
    await deps.store.memberInvitationSummary({
      at: new Date(deps.nowMs()).toISOString(),
    }),
  );
}

async function listAccounts(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  url: URL,
): Promise<OperatorAccountsPage> {
  if (!requireCapability(principal, 'account.collection.read'))
    throw createAppError('AUTHORIZATION');
  const query = operatorAccountsQuerySchema.safeParse(
    Object.fromEntries(url.searchParams.entries()),
  );
  if (!query.success) throw createAppError('VALIDATION');
  const cursor = cursorOf(query.data.cursor);
  if (cursor && cursor.access !== query.data.access)
    throw createAppError('VALIDATION');
  const rows = await deps.store.listOperatorAccounts({
    access: query.data.access,
    limit: query.data.limit + 1,
    after: cursor && { requestedAt: cursor.requestedAt, userId: cursor.userId },
  });
  const items = rows.slice(0, query.data.limit);
  const last = items.at(-1);
  return operatorAccountsPageSchema.parse({
    items,
    nextCursor:
      rows.length > query.data.limit && last
        ? encodeCursor({
            v: 1,
            access: query.data.access,
            requestedAt: last.requestedAt,
            userId: last.userId,
          })
        : null,
  });
}

/**
 * SHA3-256 of the command's semantic identity: service, operator, action,
 * target, desired state and expected revision. Transport details (nonce,
 * timestamp, key id) are left out, so a retry under a rotated key replays.
 */
const commandDigest = (
  deps: OperatorApiDependencies,
  principal: Extract<AuthorizationPrincipal, { kind: 'operator_service' }>,
  targetUserId: string,
  command: { state: string; expectedRevision: number },
) =>
  sha3Hex(
    JSON.stringify([
      principal.serviceId,
      principal.operatorRef,
      'account.beta_access.update',
      targetUserId,
      command.state,
      command.expectedRevision,
    ]),
  );

async function setBetaAccess(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  targetUserId: string,
  {
    body,
    signedAtMs,
  }: { readonly body: Uint8Array; readonly signedAtMs: number },
) {
  if (principal.kind !== 'operator_service')
    throw createAppError('AUTHORIZATION');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw createAppError('VALIDATION');
  }
  const command = betaAccessCommandSchema.safeParse(parsed);
  if (!command.success) throw createAppError('VALIDATION');
  const outcome = await runBetaAccessCommand(
    deps.store,
    {
      commandId: command.data.commandId,
      serviceId: principal.serviceId,
      operatorRef: principal.operatorRef,
      targetUserId,
      desired: command.data.state,
      expectedRevision: command.data.expectedRevision,
      requestDigest: commandDigest(deps, principal, targetUserId, command.data),
      adminAuditHead: command.data.adminAuditHead,
      nextId: deps.nextId,
      // The verifier admitted it within skew; it commits only while still so.
      live: () => deps.nowMs() <= signedAtMs + operatorLimits.skewMs,
    },
    (account) =>
      requireCapability(principal, 'account.beta_access.update', account),
  );
  if (outcome.kind === 'applied')
    deps.logger.log(
      'operator.command.applied',
      {
        operation: 'operator.beta_access',
        requestId: command.data.commandId,
        userId: targetUserId,
        cause: outcome.result.outcome,
      },
      'Operator beta access command applied',
    );
  return outcome.result;
}

const parseBody = (body: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw createAppError('VALIDATION');
  }
};

/** The open report queue, oldest first (ADR 0103). */
async function listReports(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  url: URL,
) {
  if (!requireCapability(principal, 'report.collection.read'))
    throw createAppError('AUTHORIZATION');
  const query = operatorReportsQuerySchema.safeParse(
    Object.fromEntries(url.searchParams.entries()),
  );
  if (!query.success) throw createAppError('VALIDATION');
  const items = await deps.store.listOperatorReports({
    limit: query.data.limit,
  });
  return operatorReportsPageSchema.parse({ items });
}

/** Closes a report and applies its action, once per command (ADR 0103). */
async function resolveReport(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  reportId: string,
  {
    body,
    signedAtMs,
  }: { readonly body: Uint8Array; readonly signedAtMs: number },
) {
  if (
    principal.kind !== 'operator_service' ||
    !requireCapability(principal, 'report.resolve')
  )
    throw createAppError('AUTHORIZATION');
  const command = reportResolveCommandSchema.safeParse(parseBody(body));
  if (!command.success) throw createAppError('VALIDATION');
  const nowMs = deps.nowMs();
  const now = new Date(nowMs);
  const result = await deps.store.resolveReport({
    commandId: command.data.commandId,
    reportId,
    serviceId: principal.serviceId,
    operatorRef: principal.operatorRef,
    resolution:
      command.data.outcome === 'suspended'
        ? {
            outcome: 'suspended',
            suspendUntil: new Date(
              nowMs + command.data.suspendDays * 86_400_000,
            ).toISOString(),
          }
        : { outcome: command.data.outcome },
    requestDigest: sha3Hex(
      JSON.stringify([
        principal.serviceId,
        principal.operatorRef,
        'report.resolve',
        reportId,
        command.data.outcome,
        command.data.outcome === 'suspended' ? command.data.suspendDays : null,
      ]),
    ),
    adminAuditHead: command.data.adminAuditHead,
    now: now.toISOString(),
    purgeAfter: new Date(nowMs + REPORT_EVIDENCE_RETENTION_MS).toISOString(),
    nextId: deps.nextId,
    restrictionRules,
    live: () => deps.nowMs() <= signedAtMs + operatorLimits.skewMs,
  });
  deps.logger.log(
    'operator.command.applied',
    {
      operation: 'operator.report_resolve',
      requestId: command.data.commandId,
      cause: command.data.outcome,
    },
    'Operator report command applied',
  );
  return result;
}

/** Suspensions and bans in force, for an operator to lift. */
async function listRestrictions(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  url: URL,
) {
  if (!requireCapability(principal, 'moderation.collection.read'))
    throw createAppError('AUTHORIZATION');
  const query = operatorRestrictionsQuerySchema.safeParse(
    Object.fromEntries(url.searchParams.entries()),
  );
  if (!query.success) throw createAppError('VALIDATION');
  let after: { readonly startsAt: string; readonly id: string } | null = null;
  if (query.data.cursor !== undefined) {
    try {
      const cursor = operatorRestrictionsCursorSchema.parse(
        JSON.parse(
          Buffer.from(query.data.cursor, 'base64url').toString('utf8'),
        ),
      );
      after = { startsAt: cursor.startsAt, id: cursor.id };
    } catch {
      throw createAppError('VALIDATION');
    }
  }
  const rows = await deps.store.listOperatorRestrictions({
    now: new Date(deps.nowMs()).toISOString(),
    limit: query.data.limit + 1,
    after,
  });
  const items = rows.slice(0, query.data.limit);
  const last = items.at(-1);
  return operatorRestrictionsSchema.parse({
    items,
    nextCursor:
      rows.length > query.data.limit && last
        ? encodeCursor({ v: 1, startsAt: last.startsAt, id: last.id })
        : null,
  });
}

/** Lifts a suspension or ban; the record stays. */
async function liftModeration(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  actionId: string,
  {
    body,
    signedAtMs,
  }: { readonly body: Uint8Array; readonly signedAtMs: number },
) {
  if (
    principal.kind !== 'operator_service' ||
    !requireCapability(principal, 'moderation.lift')
  )
    throw createAppError('AUTHORIZATION');
  const command = moderationLiftCommandSchema.safeParse(parseBody(body));
  if (!command.success) throw createAppError('VALIDATION');
  return deps.store.liftModeration({
    commandId: command.data.commandId,
    actionId,
    serviceId: principal.serviceId,
    operatorRef: principal.operatorRef,
    requestDigest: sha3Hex(
      JSON.stringify([
        principal.serviceId,
        principal.operatorRef,
        'moderation.lift',
        actionId,
      ]),
    ),
    adminAuditHead: command.data.adminAuditHead,
    now: new Date(deps.nowMs()).toISOString(),
    live: () => deps.nowMs() <= signedAtMs + operatorLimits.skewMs,
  });
}

/** The owner's aggregate business overview (docs/operations/business-overview.md): counts, never rows. */
async function readBusinessOverview(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  url: URL,
) {
  const decision = authorize({
    principal,
    capability: 'business.overview.read',
    resource: { kind: 'business_overview' },
    context: { account: null },
  });
  if (!decision.allow) throw createAppError('AUTHORIZATION');
  const query = businessOverviewQuerySchema.safeParse(
    Object.fromEntries(url.searchParams.entries()),
  );
  if (!query.success) throw createAppError('VALIDATION');
  return deps.store.readBusinessOverview({
    now: new Date(deps.nowMs()).toISOString(),
    days: query.data.days,
    billingMode: deps.billingMode,
  });
}

async function readCommand(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  commandId: string,
): Promise<OperatorCommandState> {
  if (principal.kind !== 'operator_service')
    throw createAppError('AUTHORIZATION');
  if (
    !(
      [
        'account.beta_access.update',
        'beta.preapproval.update',
        'flag.state.update',
      ] as const
    ).some((action) => mayReadOperatorCommand(principal, action))
  )
    throw createAppError('AUTHORIZATION');
  const command = await deps.store.readOperatorCommand({
    commandId,
    serviceId: principal.serviceId,
  });
  if (!command) throw createAppError('NOT_FOUND');
  if (!mayReadOperatorCommand(principal, command.action))
    throw createAppError('AUTHORIZATION');
  return command;
}

async function listPreapprovals(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  url: URL,
) {
  if (!requireCapability(principal, 'beta.preapproval.read'))
    throw createAppError('AUTHORIZATION');
  const parsed = preapprovalQuerySchema.safeParse(
    Object.fromEntries(url.searchParams),
  );
  if (!parsed.success) throw createAppError('VALIDATION');
  const rows = await deps.store.listBetaPreapprovals({
    limit: parsed.data.limit + 1,
    ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
  });
  const items = [...rows].slice(0, parsed.data.limit);
  const last = items.at(-1);
  return preapprovalPageSchema.parse({
    items,
    nextCursor:
      rows.length > parsed.data.limit && last !== undefined ? last.id : null,
  });
}

async function updatePreapproval(
  deps: OperatorApiDependencies,
  principal: AuthorizationPrincipal,
  request: { readonly body: Uint8Array; readonly signedAtMs: number },
) {
  if (
    principal.kind !== 'operator_service' ||
    !requireCapability(principal, 'beta.preapproval.update')
  )
    throw createAppError('AUTHORIZATION');
  const parsed = preapprovalCommandSchema.safeParse(parseBody(request.body));
  if (!parsed.success) throw createAppError('VALIDATION');
  const semantic =
    parsed.data.operation === 'add'
      ? [parsed.data.operation, parsed.data.email, parsed.data.invite]
      : [
          parsed.data.operation,
          parsed.data.preapprovalId,
          parsed.data.expectedRevision,
        ];
  return runPreapprovalCommand(deps.store, {
    command: parsed.data,
    serviceId: principal.serviceId,
    operatorRef: principal.operatorRef,
    requestDigest: sha3Hex(
      JSON.stringify([
        principal.serviceId,
        principal.operatorRef,
        'beta.preapproval.update',
        semantic,
      ]),
    ),
    nextId: deps.nextId,
    live: () => deps.nowMs() <= request.signedAtMs + operatorLimits.skewMs,
  });
}
