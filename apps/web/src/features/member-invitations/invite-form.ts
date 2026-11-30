import {
  MEMBER_INVITATION_DAYS,
  memberInvitationAllowance,
  memberInvitationCommandSchema,
  type InvitationRefusal,
  type MemberInvitationCommand,
  type MemberInvitationStatus,
} from '@daisy/protocol/member-invitation';
import { z } from 'zod';

/**
 * What an invite form answers (LAUNCH-13.1): nothing yet; an email sent; a
 * link to share, shown once; a refusal in words, keeping the address typed;
 * or the call never arriving.
 */
export type InviteFormState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sent'; readonly notice: string }
  | { readonly kind: 'link'; readonly link: string; readonly notice: string }
  | {
      readonly kind: 'refused';
      readonly notice: string;
      readonly email: string;
    }
  | {
      readonly kind: 'unavailable';
      readonly notice: string;
      readonly email: string;
    };

export const initialInviteForm: InviteFormState = { kind: 'idle' };

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value.trim() : '';
};

/**
 * The command a form names: the pressed button's channel, the address for
 * an email, and the Room and seat kind when sent from a Room's dialog.
 * Null when it names nothing sendable (an email channel with a bad address).
 */
export const inviteCommandOf = (
  form: FormData,
): MemberInvitationCommand | null => {
  const roomId = text(form, 'roomId');
  const room =
    roomId === '' ? null : { roomId, seat: text(form, 'seat') || 'side' };
  const parsed = memberInvitationCommandSchema.safeParse(
    text(form, 'channel') === 'link'
      ? { channel: 'link', room }
      : { channel: 'email', email: text(form, 'email'), room },
  );
  return parsed.success ? parsed.data : null;
};

/** Each refusal in the words the inviter reads. */
export const invitationRefusalWords = (reason: InvitationRefusal): string => {
  switch (reason) {
    case 'not-admitted':
      return 'Only members with full access can invite people.';
    case 'allowance-spent':
      return `You have ${memberInvitationAllowance} invitations waiting or not yet debated. One comes back when someone you invited plays their first round, or when an invitation ends.`;
    case 'own-address':
      return 'That is your own email address.';
    case 'email-needs-adult':
      return 'Create a link and share it yourself: Daisy does not send invitation emails for members under 18.';
    case 'room-unavailable':
      return 'You can invite to this Room only while you host it and it gathers players.';
  }
};

const answerSchema = z.union([
  z.object({ kind: z.literal('created'), linkPath: z.string().nullable() }),
  z.object({
    refusal: z.enum([
      'not-admitted',
      'allowance-spent',
      'own-address',
      'email-needs-adult',
      'room-unavailable',
    ]),
  }),
]);

/** The route's answer, as the form shows it. The link is made absolute to be copied. */
export const inviteAnswerOf = (
  body: unknown,
  form: FormData,
  origin: string,
): InviteFormState => {
  const email = text(form, 'email');
  const parsed = answerSchema.safeParse(body);
  if (!parsed.success) return inviteUnavailable(form);
  if ('refusal' in parsed.data)
    return {
      kind: 'refused',
      notice: invitationRefusalWords(parsed.data.refusal),
      email,
    };
  return parsed.data.linkPath === null
    ? {
        kind: 'sent',
        notice: `Invitation sent to ${email}. It lasts ${MEMBER_INVITATION_DAYS} days.`,
      }
    : {
        kind: 'link',
        link: new URL(parsed.data.linkPath, origin).toString(),
        notice: `Copy this link and send it to one person. It works once, for ${MEMBER_INVITATION_DAYS} days, and is shown only now.`,
      };
};

export const inviteUnavailable = (form: FormData): InviteFormState => ({
  kind: 'unavailable',
  notice: 'That did not work. Try again.',
  email: text(form, 'email'),
});

export const inviteRejected = (form: FormData): InviteFormState => ({
  kind: 'refused',
  notice: 'Enter an email address, or create a link instead.',
  email: text(form, 'email'),
});

/** An invitation's state, as its inviter reads it. */
export const invitationStatusWords = (
  status: MemberInvitationStatus,
  member: string | null,
  reachedFirstRound: boolean,
): string => {
  switch (status) {
    case 'pending':
      return 'Waiting';
    case 'accepted':
      return member === null
        ? 'Joined'
        : reachedFirstRound
          ? `@${member} joined and has debated`
          : `@${member} joined`;
    case 'withdrawn':
      return 'Withdrawn';
    case 'superseded':
      return 'Joined from another invitation';
    case 'expired':
      return 'Expired';
  }
};
