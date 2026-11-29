import { z } from 'zod';
import { idSchema } from './primitives';

/**
 * How a web outage is bounded for every microphone (LAUNCH-7, DEC-534). Web
 * renews one floor-governance instant; the media worker's floor guard closes
 * every open microphone once it lapses. Web, the worker and the stated bound
 * all read these; nothing restates the numbers.
 */

/**
 * How long floor governance lasts past web's last renewal: the one product
 * value (DEC-534). Four missed renewals are tolerated before microphones close.
 */
export const FLOOR_GOVERNANCE_LAPSE_MS = 5_000;
/** How often every live web process renews governance. */
export const FLOOR_GOVERNANCE_RENEW_MS = 1_000;
/** How often the floor guard reads governance, and how long one read may take. */
export const FLOOR_GUARD_EVERY_MS = 1_000;
export const FLOOR_GUARD_READ_MS = 1_000;
/** Each LiveKit call the guard makes: its participant list, then its closes. */
export const FLOOR_GUARD_CALL_MS = 2_000;
/**
 * Web opens publishing only with at least this much governance left: one
 * write's 2 s deadline and half a second for the Round lock it waits on, so
 * an open it sends lands before governance lapses. The guard's estimate of
 * the lapse can run early by its own read's latency; an open landing in that
 * window is closed on the guard's next pass (ADR 0943, "What it does not
 * cover").
 */
export const FLOOR_OPEN_MARGIN_MS = 2_500;
/** How long a guard credential lets the guard administer its one room. */
export const FLOOR_GUARD_CREDENTIAL_MS = 600_000;
/**
 * How much sooner than its token the guard stops trusting a credential, for
 * the clocks between web, which signs it, and LiveKit, which checks it.
 */
export const FLOOR_GUARD_CREDENTIAL_MARGIN_MS = 30_000;
/** A credential is asked for again once this little of it is left. */
export const FLOOR_GUARD_CREDENTIAL_RENEW_MS = 300_000;

/**
 * The stated bound: from web's last renewal to every microphone grant closed,
 * while LiveKit answers. Governance lapses, the guard's next read finds it,
 * then one participant list and one batch of closes.
 */
export const FLOOR_OUTAGE_BOUND_MS =
  FLOOR_GOVERNANCE_LAPSE_MS +
  FLOOR_GUARD_EVERY_MS +
  FLOOR_GUARD_READ_MS +
  2 * FLOOR_GUARD_CALL_MS;

/**
 * The guard asks for one session's credential. `closed` says it closed that
 * session's microphones during a lapse that has since ended, so web asks for
 * the floor again and the engine reopens what it grants.
 */
export const floorGuardRequestSchema = z.strictObject({
  guardId: idSchema,
  sessionId: idSchema,
  closed: z.boolean(),
});
export type FloorGuardRequest = z.infer<typeof floorGuardRequestSchema>;

/** Room administration for one vendor room, for a short time; never a join. */
export const floorGuardCredentialSchema = z.strictObject({
  sessionId: idSchema,
  room: idSchema,
  /** LiveKit's server API on every node: any node reaches any room. */
  urls: z
    .array(
      z
        .url({ protocol: /^https?$/ })
        // No credentials in the address: the token is the only authority.
        .refine((value) => /^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/.test(value)),
    )
    .min(1)
    .max(8),
  /** Lives FLOOR_GUARD_CREDENTIAL_MS; the guard counts from before it asked. */
  token: z.string().min(1).max(16384),
  /**
   * How much longer web governs by its own last renewal, zero once it does
   * not: the guard's second witness when it cannot read the database.
   */
  governedForMs: z.int().min(0).max(FLOOR_GOVERNANCE_LAPSE_MS),
});
export type FloorGuardCredential = z.infer<typeof floorGuardCredentialSchema>;
