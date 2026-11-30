import { refusedKey, refusedKeys } from '@daisy/config';
import { z } from 'zod';

/**
 * The production server's own launch settings, validated: it refuses any
 * NODE_ENV but production, the port defaults to 3000, and the listen address
 * (`LISTEN_HOST`, an IP literal) defaults to every interface. A refusal
 * names the key, never its value (ISSUE-620).
 */
export function readStartOptions(
  env: Readonly<Record<string, string | undefined>>,
) {
  if (env.NODE_ENV !== 'production')
    throw refusedKey('start', 'NODE_ENV', env, 'must be production');
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .safeParse(env.PORT ?? 3000);
  const host = listenHost(env.LISTEN_HOST);
  if (!port.success || host === null)
    throw refusedKeys(
      'start',
      [
        ...(port.success ? [] : ['PORT']),
        ...(host === null ? ['LISTEN_HOST'] : []),
      ],
      env,
    );
  return { port: port.data, host };
}

/** Unset or blank listens on every interface, as realtime's REALTIME_HOST does; null is refused. */
const listenHost = (value: string | undefined): string | null => {
  if (value === undefined || value.trim() === '') return '0.0.0.0';
  const parsed = z.union([z.ipv4(), z.ipv6()]).safeParse(value);
  return parsed.success ? parsed.data : null;
};
