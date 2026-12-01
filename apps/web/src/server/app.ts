import { decisionRelease } from '../features/notifications/decision-release';
import { nowMs } from '@daisy/clock';
import { isTemporaryRefusal } from '@daisy/db/capacity';
import {
  studentsLive,
  studentsLiveOrNothing,
} from '../features/spectating/students-live';
import { liveLinkedAdults } from '../features/spectating/linked-adults';
import { roundViewReader } from '../features/round-runtime/reads';
import type { NativeBillingRuntime } from '../features/billing/native-contract';
import { createServerAnalytics } from '../features/analytics/server-adapter';
import { createAnalyticsDelivery } from '../features/analytics/delivery';
import { analyticsConfiguration } from '../features/analytics/config';
import { createPostHogErasure } from '../features/analytics/erase-vendor';
import {
  aiSeatAvailability,
  aiAdmissionOptions,
  roundWorkerDatabaseOptions,
  type AiSeatAvailability,
} from '../features/round-runtime/worker-policy';
import type { MessagingFileRuntime } from '../features/messaging/files/runtime';
import { readRealtimePublicUrl } from '@daisy/config';
import type { MessagingRuntimePolicy } from '../features/messaging/composition';
import type { RoomPolicy } from '../features/room-runtime/room-policy';
import type { Clock, IdGenerator, Waits } from '@daisy/clock';
import {
  readAuthConfig,
  readMailConfig,
  readServerConfig,
  type AuthConfig,
  type MailConfig,
} from '@daisy/config';
import { createOpenRouter, type OpenRouter } from '@daisy/ai-voice';
import { openWebDatabase } from './database';
import { broadcastFeedUrls } from '../features/spectating/feed-url';
import { createWatchRoundSnapshots } from '../features/spectating/read-timeline';
import { createCachedLiveReads } from '../features/watch/cached-live-reads';
import { createAppError, errorCodeOf } from '@daisy/errors';
import { createLogger } from '@daisy/logger';
import { createDrainState } from '@daisy/observability';
import { createSentryErrorReporter } from '../features/telemetry/sentry-reporter';
import { createRedis } from '@daisy/redis';
import { createResendSender, type Fetch } from '../features/mail/resend-sender';
import {
  createProcessLimiter,
  createRateLimiter,
  withProcessFallback,
} from './rate-limit';
import { createAuthServer, type AuthServer } from '../features/auth/server';
import { resolveSession } from '../features/auth/identity';
import type { AfterResponseLimits } from '../features/auth/after-response';
import { createResendWebhook } from '../features/mail/webhook';
import { createSendMail } from '../features/mail/send-mail';
import { deriveRecipientSubkey } from '../features/mail/recipient-key';
import type { Deliver, MailPurpose } from '../features/mail/types';
import {
  createAlertRecorder,
  withAlertRecording,
} from '../features/ops/alert-recorder';
import {
  parseMessagingFileLimits,
  parseMessagingPolicyLimits,
} from '../features/messaging/beta-limits';
import {
  deployedMessagingPolicy,
  tightenMessagingPolicy,
} from '../features/messaging/beta-policy';
import {
  dec251ContactsPolicy,
  tightenContactsPolicy,
} from '../features/contacts/request-policy';
import {
  createMetricsStore,
  type MetricsStore,
} from '../features/ops/metrics-store';
import { recordingObjectStore } from '../features/recording/tigris-object-store';
import { profilePhotoObjects } from '../features/profile/photo/bucket';
import { configuredScanner } from '../features/image-intake/scanner-config';
import type { PhotoClassifier } from '../features/profile/photo/ports';
import { createRequestNetwork } from './request-network';

export type AppDependencies = {
  /** Injected lazy customer-facing Billing composition; transport is owned by the process edge. */
  readonly billingNative?: () => NativeBillingRuntime;
  readonly roomPolicy?: RoomPolicy;
  /** Fixtures that seat bots with no worker state it; otherwise from config. */
  readonly aiSeats?: AiSeatAvailability;
  /**
   * An isolated composition may inject a policy. Deployed processes select
   * the validated staging activation; MESSAGING_POLICY only tightens rates.
   */
  readonly messagingPolicy?: MessagingRuntimePolicy;
  /** Explicit attachment vendors/budgets; principal-bound stores are composed per operation. */
  readonly messagingFiles?: MessagingFileRuntime;
  /** Raw environment, validated here and nowhere else. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Outbound HTTP (the Resend mail transport). */
  readonly fetch: Fetch;
  readonly clock: Clock;
  /** Injected time for every wait, deadline and one-shot (ADR 0915). */
  readonly waits: Waits;
  readonly ids: IdGenerator;
  /** OS-CSPRNG bearer capability, supplied only by the process edge. */
  readonly nextWorkerToken?: () => string;
  /** Where log lines go; standard output when omitted. */
  readonly logDestination?: { readonly write: (line: string) => void };
  /**
   * Narrower bounds for auth's handed-off work, for suites that must fill
   * them with a few requests; production uses the defaults.
   */
  readonly afterResponseLimits?: AfterResponseLimits;
  /** A ready Redis client in place of dialing `REDIS_URL`: the seam integration suites bound key expiry at (ISSUE-237). */
  readonly redisClient?: NonNullable<
    Parameters<typeof createRedis>[0]['client']
  >;
};

/**
 * The composition root: one call builds the whole web application graph
 * (validated config, logger, database, Redis, auth, rate limiter, mail and
 * the delivery webhook) from explicit dependencies. It reads no ambient
 * state, so any number of instances coexist in one process; only the
 * process edge (`process-app.ts`) keeps one for the server to share.
 *
 * Database and Redis clients dial lazily, so building an app contacts
 * nothing. Auth configuration is validated when auth is first used (ADR
 * 0020: baseline startup never requires auth variables); each instance
 * composes auth at most once.
 */
export function createApp({
  env,
  roomPolicy,
  aiSeats,
  messagingPolicy,
  messagingFiles,
  fetch,
  clock,
  waits,
  ids,
  nextWorkerToken,
  logDestination,
  afterResponseLimits,
  redisClient,
  billingNative,
}: AppDependencies) {
  const config = readServerConfig(env);
  const analytics = analyticsConfiguration(config);
  const baseLogger = createLogger({
    service: 'web',
    level: config.LOG_LEVEL,
    appVersion: config.APP_VERSION,
    gitCommit: config.GIT_COMMIT,
    ...(logDestination ? { destination: logDestination } : {}),
  });
  const metrics: MetricsStore = createMetricsStore();
  const redis = createRedis({
    url: config.REDIS_URL,
    namespace: config.REDIS_NAMESPACE,
    eventSink: baseLogger.log,
    waits,
    ...(redisClient ? { client: redisClient } : {}),
  });
  const alertRecorder = createAlertRecorder({ redis, clock });
  // AUTH-7.7: every existing `logger.log` call site (auth, retention, HTTP)
  // feeds both the durable Redis alert state and the in-process metrics
  // counters, once each, with no per-site change.
  const logger = withAlertRecording(baseLogger, alertRecorder, metrics);
  const requestNetwork = createRequestNetwork();
  const database = openWebDatabase({
    decisionRelease,
    url: config.DATABASE_URL,
    eventSink: logger.log,
    fairnessKey: requestNetwork.current,
    nextActorId: () => ids.next(),
    waits,
    ...roundWorkerDatabaseOptions(config, nextWorkerToken),
    ...aiAdmissionOptions(config),
  });
  const analyticsServer = createServerAnalytics({
    key: analytics.serverKey,
    host: analytics.host,
    fetch,
  });
  const analyticsDelivery = createAnalyticsDelivery({
    deliver: async (message) => {
      const consent = await database.readAnalyticsConsent(message.userId);
      if (consent) await analyticsServer.track({ ...message, consent });
    },
  });
  let authConfig: AuthConfig | undefined;
  let mailConfig: MailConfig | undefined;
  let auth: AuthServer | undefined;
  let mailWebhook: ReturnType<typeof createResendWebhook> | undefined;
  let mailTransport: ReturnType<typeof createSendMail> | undefined;
  /** Parsed once, on first use, by auth alone. */
  const readAuth = (): AuthConfig => (authConfig ??= readAuthConfig(env));
  /**
   * Parsed once, on first use, by the mail transport, its webhook and auth's
   * recipient keys; never through auth's configuration (ISSUE-780).
   */
  const readMail = (): MailConfig => (mailConfig ??= readMailConfig(env));
  const emailSender = (mail: MailConfig) =>
    createResendSender({
      apiKey: mail.RESEND_API_KEY,
      from: mail.EMAIL_FROM,
      nowMs: () => nowMs(clock),
      ids,
      fetch,
      waits,
    });
  const ledger = {
    isSuppressed: (hash: string) => database.isRecipientSuppressed(hash),
    record: (input: Parameters<typeof database.recordEmailDelivery>[0]) =>
      database.recordEmailDelivery(input),
  };
  // The application's one rate limiter: auth's gates and every feature that
  // throttles share it (ISSUE-766), never reaching it through auth.
  const limiter = createRateLimiter(redis);
  // The Round's member budget (LAUNCH-8.8b, ADR 0973): the shared limiter, or this
  // process's own count while Redis cannot answer, said once per outage.
  const roundLimiter = withProcessFallback({
    shared: limiter,
    local: createProcessLimiter({ nowMs: waits.nowMs }),
    degraded: (degraded) =>
      degraded
        ? baseLogger.log(
            'round.budget.degraded',
            {},
            'Redis cannot answer: the Round routes count their budget in this process',
          )
        : baseLogger.log(
            'round.budget.restored',
            {},
            'Redis answers again: the Round routes share their budget',
          ),
  });

  const composeAuth = (): AuthServer => {
    const authConfig = readAuth();
    return createAuthServer({
      getActorByUserId: (userId) => database.getActorByUserId(userId),
      getParticipationByUserId: (userId) =>
        database.getParticipationByUserId(userId),
      config: authConfig,
      recipientSubkey: deriveRecipientSubkey(readMail().RECIPIENT_HASH_SECRET),
      database: database.authAdapter,
      emailSender: emailSender(readMail()),
      limiter,
      ledger,
      revokeOtherSessions: (userId, keepToken) =>
        database.revokeOtherSessions(userId, keepToken),
      completeEmailChange: (input) => database.completeEmailChange(input),
      revokeSessionUnlessAddressHeld: (input) =>
        database.revokeSessionUnlessAddressHeld(input),
      logger,
      clock,
      ids,
      afterResponseLimits,
    });
  };
  const composeMailWebhook = () => {
    const mail = readMail();
    // Refuses rather than accept unsigned deliveries.
    if (!mail.RESEND_WEBHOOK_SECRET) throw createAppError('INFRASTRUCTURE');
    return createResendWebhook({
      secret: mail.RESEND_WEBHOOK_SECRET,
      apiKey: mail.RESEND_API_KEY,
      clock,
      apply: (input) => database.applyEmailDeliveryEvent(input),
    });
  };
  let aiVoice: OpenRouter | undefined;
  const policy = parseMessagingPolicyLimits(
    tightenMessagingPolicy(
      messagingPolicy ??
        deployedMessagingPolicy(config.MESSAGING_PRIVATE_GROUPS),
      config.MESSAGING_POLICY,
    ),
  );
  const drainState = createDrainState([database, redis]);
  let startupChecked = true;
  const reporter = createSentryErrorReporter();
  /**
   * Watch's "Your students, live" (ADR 0155). Composed here, in the process
   * app, so a Round read's refusal is one of this process's own errors.
   */
  const readStudentsLive = studentsLive({
    candidates: (member: {
      readonly userId: string;
      readonly actorId: string;
      readonly lobbyId?: string;
    }) => database.readStudentLiveRounds(member.userId, member.lobbyId),
    view: roundViewReader(database, liveLinkedAdults({ database })),
    nowMs: () => nowMs(clock),
  });
  // Per-app state every copy of a module must share: Next bundles route
  // code beside the process's own, so a module-level map would hold one
  // runtime per copy and the process's shutdown would stop only its own
  // (ADR 0917).
  const shared = new Map<string, unknown>();
  return {
    /** The value `key` names for this app, created once by its first caller. */
    held: <Value>(key: HeldKey<Value>, create: () => Value): Value => {
      if (!shared.has(key)) shared.set(key, create());
      return shared.get(key) as Value;
    },
    /** The value `key` names, if anything created it; never creates. */
    heldIfAny: <Value>(key: HeldKey<Value>): Value | undefined =>
      shared.get(key) as Value | undefined,
    billingNative(): NativeBillingRuntime | null {
      return billingNative?.() ?? null;
    },
    config,
    websocketEndpoint: readRealtimePublicUrl({
      REALTIME_PUBLIC_URL: config.REALTIME_PUBLIC_URL,
      NODE_ENV: config.NODE_ENV,
    }),
    roomPolicy: roomPolicy ?? config.ROOM_POLICY ?? null,
    aiSeats: aiSeats ?? aiSeatAvailability(config),
    messagingPolicy: policy,
    /** DEC-251's social request budget; `CONTACTS_POLICY` may only tighten it. */
    contactsPolicy: tightenContactsPolicy(
      dec251ContactsPolicy,
      config.CONTACTS_POLICY,
    ),
    messagingFiles: messagingFiles
      ? parseMessagingFileLimits(messagingFiles, policy)
      : null,
    /** The private Recording bucket; a deployment without it refuses every object. */
    recordingObjects: recordingObjectStore(env),
    /** The private profile photo bucket; null refuses every upload (ADR 0143). */
    profilePhotoObjects: profilePhotoObjects(env),
    /** The malware scanner photo intake requires; null refuses every upload. */
    imageScanner: configuredScanner(env, waits),
    /**
     * The automated photo check. None is approved yet (PROF-12, owner), so
     * every photo waits for an operator: nothing unchecked is ever public.
     */
    profilePhotoClassifier: null as PhotoClassifier | null,
    clock,
    /** Injected time for every wait, deadline and one-shot (ADR 0915). */
    waits,
    ids,
    logger,
    /**
     * ADR 0037: the app's scrubbed raw-error destination. Inert until a
     * runtime config initializes the SDK with its DSN; every consumer
     * receives it as an argument, never through a locator.
     */
    reporter,
    database,
    /** What Watch pages render from: one read per Round per second, whoever asks. */
    watchRounds: createWatchRoundSnapshots({
      store: database,
      clock,
      feedUrlOf: broadcastFeedUrls(config.BROADCAST_PUBLIC_ORIGIN),
    }),
    /** The Live listing, likewise. */
    liveReads: createCachedLiveReads({ store: database, clock }),
    /**
     * The running Youth Rounds a member's students debate in, for the
     * Lobby's live rows (ADR 0155); none when they cannot be read.
     */
    studentRoundIds: async (member: { readonly userId: string }) => {
      try {
        return (await database.readStudentLiveRounds(member.userId)).map(
          (round) => round.roundId,
        );
      } catch (error) {
        // A self-clearing pool refusal is expected under load, not an error.
        if (!isTemporaryRefusal(error))
          reporter.capture(error, {
            requestId: ids.next(),
            route: 'lobby.student_rounds',
            errorCode: errorCodeOf(error, 'INTERNAL'),
          });
        return [];
      }
    },
    /** Watch's "Your students, live", or nothing when it cannot be read. */
    studentsLive: studentsLiveOrNothing(readStudentsLive, (error) =>
      isTemporaryRefusal(error)
        ? undefined
        : reporter.capture(error, {
            requestId: ids.next(),
            route: 'watch.students_live',
            errorCode: errorCodeOf(error, 'INTERNAL'),
          }),
    ),
    redis,
    /**
     * The process's injected outbound `fetch`, for a feature that composes
     * its own vendor adapter: tests and the browser suites replace it, so no
     * adapter reaches the network on its own.
     */
    fetch,
    /** AUTH-7.7's bounded-cardinality in-process counters (`/api/ops/metrics`). */
    metrics,
    /** The alert state this process keeps without Redis (ISSUE-191). */
    localAlertState: {
      limiterUnavailableSince: () => alertRecorder.limiterUnavailableSince(),
    },
    /**
     * The one suppression-honouring mail path (ISSUE-54) for mail outside a
     * request, such as the durable mail intent worker (ADR 0075), bound to
     * its purpose. Built on first use.
     */
    deliverMail: (purpose: MailPurpose): Deliver => {
      const mail = readMail();
      return (mailTransport ??= createSendMail({
        recipientSubkey: deriveRecipientSubkey(mail.RECIPIENT_HASH_SECRET),
        ledger,
        emailSender: emailSender(mail),
        logger,
        clock,
      }))(purpose);
    },
    /** The shared atomic rate limiter (Redis-backed, fails closed). */
    limiter,
    /** The Round routes' budget: shared, or counted in-process while Redis is down. */
    roundLimiter,
    /** The composed auth server, validated and built on first use. */
    auth: (): AuthServer => (auth ??= composeAuth()),
    /** This request's session and identity, resolved through auth (its Cookie only). */
    resolveSession: (requestHeaders: Headers) =>
      resolveSession((auth ??= composeAuth()), requestHeaders),
    /** The mail transport's configuration (ISSUE-780), validated on first use. */
    mailConfig: readMail,
    /**
     * `OPS_PROBE_TOKEN` (AUTH-7.7): refuses, like the webhook secret, rather
     * than serve `/api/ops/alerts`/`/api/ops/metrics` unauthenticated.
     */
    opsProbeToken: (): string => {
      const token = readAuth().OPS_PROBE_TOKEN;
      if (!token) throw createAppError('INFRASTRUCTURE');
      return token;
    },
    /**
     * The OpenRouter voice layer for AI debates (AIDB), built on first use;
     * refuses (AI debates unavailable) when `OPENROUTER_API_KEY` is unset.
     */
    aiVoice: (): OpenRouter => {
      if (!config.OPENROUTER_API_KEY)
        throw createAppError('INFRASTRUCTURE', 'AI debates are not configured');
      return (aiVoice ??= createOpenRouter({
        apiKey: config.OPENROUTER_API_KEY,
        fetch,
        waits,
        appUrl: config.PUBLIC_APP_URL,
      }));
    },
    /** The Resend delivery webhook; refuses when the signing secret is unset. */
    mailWebhook: () => (mailWebhook ??= composeMailWebhook()),
    /**
     * Logs how much auth work handed off past its answer is still unfinished
     * (`mail.abandoned`, a count only) when a shutdown's deadline cuts
     * it off (ISSUE-214). Silent when there is none.
     */
    reportUnfinishedWork: () => {
      const pending = auth?.pendingWork() ?? 0;
      if (pending > 0)
        logger.log(
          'mail.abandoned',
          { operation: 'server.shutdown', purpose: 'auth', pending },
          'Auth work after the answer was cut off by the shutdown deadline',
        );
    },
    posthogErasure:
      (analytics.key || analytics.serverKey) &&
      config.POSTHOG_PERSONAL_API_KEY &&
      config.POSTHOG_PROJECT_ID
        ? createPostHogErasure({
            host: analytics.managementHost,
            key: config.POSTHOG_PERSONAL_API_KEY,
            projectId: config.POSTHOG_PROJECT_ID,
            fetch,
            waits,
          })
        : null,
    analyticsDelivery,
    isDraining: drainState.isDraining,
    startupChecked: () => startupChecked,
    /** Readiness stays closed, so no traffic arrives, until this settles. */
    holdReadinessUntil(check: Promise<unknown>) {
      startupChecked = false;
      void check.finally(() => {
        startupChecked = true;
      });
    },
    /** The client network the ingress runs each request in; the lanes' fairness key. */
    requestNetwork,
    drain: drainState.drain,
    /**
     * Drains, lets auth finish the work it answered before doing (ISSUE-185),
     * then closes both pools.
     */
    close: async () => {
      drainState.drain();
      await analyticsDelivery.close();
      await analyticsServer.close();
      await auth?.settled();
      await drainState.close();
    },
  };
}

export type App = ReturnType<typeof createApp>;

/**
 * A key into `App.held`, typed by the value it names. A string, because an
 * object key would split across module copies too; its feature owns it and
 * names it `<feature>/<name>`, declared once beside its one user.
 */
export type HeldKey<Value> = string & { readonly __held?: Value };
export const heldKey = <Value>(name: `${string}/${string}`) =>
  name as HeldKey<Value>;
