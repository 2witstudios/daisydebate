import { hmacSha256Hex, sha3Hex } from '@daisy/digest';
import { tryInstantMs } from '@daisy/clock';
import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';

type SignedRequest = {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly timestamp: string;
  readonly signature: string;
};
const unauthorized = () =>
  createAppError('AUTHORIZATION', 'Worker authentication refused');
/** The operations the capture worker owns on its signed routes. */
const captureOperations = [
  'token',
  'lease',
  'read',
  'append',
  'observe',
  'seal',
  'release',
  'heard',
  'evidence',
] as const;
/** The Round a signed path names, and which of the worker's routes it is. */
const routeOf = (path: string) => {
  const parts = path.split('/');
  if (
    parts[0] !== '' ||
    parts[1] !== 'api' ||
    parts[2] !== 'internal' ||
    parts[3] !== 'media' ||
    !idSchema.safeParse(parts[4]).success
  )
    throw unauthorized();
  if (
    parts.length === 7 &&
    parts[5] === 'capture' &&
    (captureOperations as readonly string[]).includes(parts[6]!)
  )
    return { kind: 'capture' as const, roundId: parts[4]! };
  // The floor guard's one route (LAUNCH-7): a credential to close one room.
  if (parts.length === 6 && parts[5] === 'guard')
    return { kind: 'guard' as const, roundId: parts[4]! };
  throw unauthorized();
};
const route = (path: string, kind: 'capture' | 'guard') => {
  const found = routeOf(path);
  if (found.kind !== kind) throw unauthorized();
  return found.roundId;
};
const message = (input: Omit<SignedRequest, 'signature'>) => {
  if (
    input.method !== 'POST' ||
    typeof input.body !== 'string' ||
    Buffer.byteLength(input.body, 'utf8') > 128 * 1024
  )
    throw unauthorized();
  routeOf(input.path);
  return `${input.method}\n${input.path}\n${input.timestamp}\n${input.body}`;
};

function signedFields(body: string) {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw unauthorized();
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw unauthorized();
  return payload as Record<string, unknown>;
}

function workerPrincipal(body: string, roundId: string) {
  const fields = signedFields(body);
  const worker = idSchema.safeParse(fields.workerId);
  if (
    !worker.success ||
    (fields.roundId !== undefined && fields.roundId !== roundId) ||
    'serviceId' in fields ||
    'actorId' in fields
  )
    throw unauthorized();
  return {
    serviceId: `media-capture:${worker.data}`,
    workerId: worker.data,
    roundId,
  };
}

/** The floor guard is no capture worker: its own id, and no capture authority. */
function guardPrincipal(body: string, roundId: string) {
  const fields = signedFields(body);
  const guard = idSchema.safeParse(fields.guardId);
  if (
    !guard.success ||
    'workerId' in fields ||
    'roundId' in fields ||
    'serviceId' in fields ||
    'actorId' in fields
  )
    throw unauthorized();
  return {
    serviceId: `media-floor-guard:${guard.data}`,
    guardId: guard.data,
    roundId,
  };
}

/** Server-only HMAC capability; no credentials or raw request data are logged. */
export function createMediaWorkerAuthentication(input: {
  readonly secret: string;
  readonly now: () => number;
}) {
  if (!/^[A-Za-z0-9_-]{43,86}$/.test(input.secret))
    throw createAppError(
      'INFRASTRUCTURE',
      'Worker authentication is unavailable',
    );
  const key = Buffer.from(input.secret, 'base64url');
  if (
    key.length < 32 ||
    key.length > 64 ||
    key.toString('base64url') !== input.secret
  )
    throw createAppError(
      'INFRASTRUCTURE',
      'Worker authentication is unavailable',
    );
  const digest = (request: Omit<SignedRequest, 'signature'>) =>
    hmacSha256Hex(key, message(request));
  /** The signature, its timestamp and the route: the same for every worker route. */
  const authentic = (request: SignedRequest) => {
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(
        request.timestamp,
      ) ||
      !/^[0-9a-f]{64}$/.test(request.signature)
    )
      throw unauthorized();
    const now = input.now(),
      stamp = tryInstantMs(request.timestamp);
    if (
      !Number.isFinite(now) ||
      stamp === undefined ||
      new Date(stamp).toISOString() !== request.timestamp ||
      Math.abs(now - stamp) > 5000
    )
      throw unauthorized();
    // Compare SHA3-256 digests of both signatures, never the raw HMACs.
    if (sha3Hex(digest(request)) !== sha3Hex(request.signature))
      throw unauthorized();
  };
  return {
    sign(request: Pick<SignedRequest, 'method' | 'path' | 'body'>) {
      const now = input.now();
      if (!Number.isFinite(now)) throw unauthorized();
      const timestamp = new Date(now).toISOString();
      return {
        timestamp,
        signature: digest({ ...request, timestamp }),
      };
    },
    verify(request: SignedRequest) {
      authentic(request);
      return workerPrincipal(request.body, route(request.path, 'capture'));
    },
    /** The floor guard's route alone; a capture route is refused here. */
    verifyGuard(request: SignedRequest) {
      authentic(request);
      return guardPrincipal(request.body, route(request.path, 'guard'));
    },
  };
}
