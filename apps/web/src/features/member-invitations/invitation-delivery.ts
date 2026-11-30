import type { MailStore } from '@daisy/db/stores/mail';

type InvitationRead = Extract<
  Awaited<ReturnType<MailStore['readMailIntentDelivery']>>,
  { kind: 'member-invitation' }
>;
type InviterAccount = NonNullable<InvitationRead['inviterAccount']>;

/**
 * Whether a member invitation's email is still owed, at send (LAUNCH-13.2):
 * the invitation open, its inviter an admitted adult with a public username
 * (DEC-560), no other invitation email to this address within a day (one
 * claimed first and still being decided makes this one wait for it), and no
 * live account at the address that is already in, paused or restricted. The
 * inviter is told the same thing either way, so nothing here reaches them.
 */
export function decideMemberInvitationDelivery(
  read: InvitationRead,
  admitted: (account: InviterAccount) => boolean,
):
  | { readonly kind: 'not-owed' }
  /** Another email to this address was claimed first: wait for its outcome. */
  | { readonly kind: 'wait' }
  | {
      readonly kind: 'member-invitation';
      readonly to: string;
      readonly inviter: string;
      readonly sendBefore: string;
    } {
  if (
    !read.open ||
    read.inviter === null ||
    read.inviterAccount === null ||
    !admitted(read.inviterAccount) ||
    !read.inviterAdult ||
    read.addressMailedRecently ||
    read.addressAccounts.some(
      (account) =>
        account.restricted ||
        (account.state !== null && account.state !== 'pending'),
    )
  )
    return { kind: 'not-owed' };
  if (read.addressBusy) return { kind: 'wait' };
  return {
    kind: 'member-invitation',
    to: read.to,
    inviter: read.inviter,
    sendBefore: read.sendBefore,
  };
}
