import { sha3Hex } from '@daisy/digest';
import { MEMBER_INVITATION_DAYS } from '@daisy/protocol/member-invitation';
import { z } from 'zod';

/**
 * A link invitation's secret (LAUNCH-13): 32 CSPRNG bytes, never a cuid2 id
 * (DEC-302). Only its SHA3-256 digest is stored, and only while the link can
 * be accepted. The link carries it in a URL on one request only: the page it
 * opens moves it into an HttpOnly cookie, the way an unlisted Round's link
 * does, so it never sits in a later URL, referrer or log.
 */
const TOKEN_BYTES = 32;
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const newInvitationToken = (
  random: (bytes: number) => Uint8Array = (bytes) =>
    crypto.getRandomValues(new Uint8Array(bytes)),
): string => Buffer.from(random(TOKEN_BYTES)).toString('base64url');

export const isInvitationToken = (value: unknown): value is string =>
  tokenSchema.safeParse(value).success;

export const invitationLinkDigest = (token: string): string => sha3Hex(token);

/**
 * The address an inviter shares. The token is a query value, which the
 * telemetry scrubbers remove from every reported URL, never a path segment.
 */
export const invitationLinkPath = (token: string): string =>
  `/invite/link?token=${token}`;

/** The cookie that holds a link's token; page reads find it by this name. */
export const INVITATION_COOKIE = 'daisy_member_invitation';
const COOKIE_SECONDS = MEMBER_INVITATION_DAYS * 86_400;

/** Script never reads it; it lasts as long as an invitation can. */
export const invitationCookie = (
  token: string,
  { secure }: { readonly secure: boolean },
): string =>
  `${INVITATION_COOKIE}=${token}; Path=/; Max-Age=${COOKIE_SECONDS}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

/** The digest of the link this request holds, or null. */
export const presentedInvitationDigest = (
  cookieHeader: string | null,
): string | null => {
  const prefix = `${INVITATION_COOKIE}=`;
  const value = cookieHeader
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
  return isInvitationToken(value) ? invitationLinkDigest(value) : null;
};
