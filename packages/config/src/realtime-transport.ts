import { z } from 'zod';
import { parsedUrl } from './urls';
import { refusedConfiguration } from './configuration-problems';
const list = z
  .string()
  .default('')
  .transform((value) =>
    value.trim() ? value.split(',').map((item) => item.trim()) : [],
  );
const origin = z.url().refine((value) => {
  const url = parsedUrl(value);
  return (
    url !== null &&
    ['http:', 'https:'].includes(url.protocol) &&
    url.origin === value
  );
});
const positive = (fallback: number) =>
  z.coerce.number().int().positive().max(10_000).default(fallback);
const schema = z.object({
  REALTIME_ALLOWED_ORIGINS: list.pipe(z.array(origin)),
  REALTIME_MAX_SUBSCRIPTIONS: positive(64),
  REALTIME_MAX_IP_CONNECTIONS: positive(20),
  REALTIME_MAX_UNAUTHENTICATED: positive(4),
  REALTIME_MAX_ACTOR_CONNECTIONS: positive(8),
  REALTIME_RING_LIMIT: positive(2_000),
  REALTIME_MAX_IP_UPGRADES: positive(60),
  REALTIME_IP_UPGRADE_WINDOW_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(3_600_000)
    .default(60_000),
  /**
   * Whether this process is one of the bounded eligible subset that owns
   * observed resources (ADR 0089): it reserves the headers and projection
   * lanes. Fanout-only processes set it false; adding them adds no SQL.
   */
  REALTIME_OBSERVATION_OWNER: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
});
/** Local transport resource tuning, never authorization policy or membership. */
export function readRealtimeTransportConfig(
  env: Readonly<Record<string, string | undefined>>,
) {
  const parsed = schema.safeParse({
    ...env,
    REALTIME_ALLOWED_ORIGINS:
      env.REALTIME_ALLOWED_ORIGINS ?? env.PUBLIC_APP_URL,
  });
  if (!parsed.success)
    throw refusedConfiguration(
      'realtime transport',
      // Unset allowed origins fall back to PUBLIC_APP_URL: a refusal there is
      // that key's, the one the operator set (ISSUE-620).
      env.REALTIME_ALLOWED_ORIGINS === undefined
        ? parsed.error.issues.map((issue) =>
            issue.path[0] === 'REALTIME_ALLOWED_ORIGINS'
              ? { ...issue, path: ['PUBLIC_APP_URL'] }
              : issue,
          )
        : parsed.error.issues,
      env,
    );
  return {
    allowedOrigins: parsed.data.REALTIME_ALLOWED_ORIGINS,
    maxSubscriptions: parsed.data.REALTIME_MAX_SUBSCRIPTIONS,
    maxPerIp: parsed.data.REALTIME_MAX_IP_CONNECTIONS,
    maxUnauthenticated: parsed.data.REALTIME_MAX_UNAUTHENTICATED,
    maxPerActor: parsed.data.REALTIME_MAX_ACTOR_CONNECTIONS,
    ringLimit: parsed.data.REALTIME_RING_LIMIT,
    maxUpgradesPerWindow: parsed.data.REALTIME_MAX_IP_UPGRADES,
    upgradeWindowMs: parsed.data.REALTIME_IP_UPGRADE_WINDOW_MS,
    observationOwner: parsed.data.REALTIME_OBSERVATION_OWNER,
  };
}
