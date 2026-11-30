import { z } from 'zod';

/**
 * The value as a URL, or null when it is none. Zod 4 still runs a refinement
 * after `z.url()` has refused the value, so a bare `new URL(value)` there throws
 * a raw TypeError, which names no key and carries the value itself as `input`
 * (ISSUE-620). Every refinement that reads a URL reads it through this.
 */
export const parsedUrl = (value: string | undefined): URL | null =>
  value !== undefined && URL.canParse(value) ? new URL(value) : null;

const hasProtocol = (value: string, protocols: readonly string[]) =>
  protocols.includes(parsedUrl(value)?.protocol ?? '');

export const databaseUrl = z
  .url()
  .refine(
    (value) => hasProtocol(value, ['postgres:', 'postgresql:']),
    'Expected PostgreSQL URL',
  );
export const redisUrl = z
  .url()
  .refine(
    (value) => hasProtocol(value, ['redis:', 'rediss:']),
    'Expected Redis URL',
  );
