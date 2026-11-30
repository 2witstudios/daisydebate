import {
  MEMBER_INVITATION_DAYS,
  memberInvitationAllowance,
  memberInvitationCommandSchema,
  type InvitationRefusal,
  type MemberInvitationCommand,
  type MemberInvitationStatus,
} from '@daisy/protocol/member-invitation';
import { z } from 'zod';

/** What the form keeps for another try: the address typed and the seat chosen. */
type Kept = { readonly email: string; readonly seat: string };

/**
 * What an invite form answers (LAUNCH-13.1): nothing yet; an email sent; a
 * link to share, shown once; a refusal in words; or unacknowledged, when the
 * answer was lost and the invitation may already exist. A refusal and an
 * unacknowledged answer keep the address and seat, so a retry posts them
 * unchanged.
 */
export type InviteFormState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sent'; readonly notice: string }
  | { readonly kind: 'link'; readonly link: string; readonly notice: string }
  | ({ readonly kind: 'refused'; readonly notice: string } & Kept)
  | ({ readonly kind: 'unacknowledged'; readonly notice: string } & Kept);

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
const kept = (form: FormData): Kept => ({
  email: text(form, 'email'),
  seat: text(form, 'seat'),
});

export const inviteAnswerOf = (
  body: unknown,
  form: FormData,
  origin: string,
): InviteFormState => {
  const email = text(form, 'email');
  const parsed = answerSchema.safeParse(body);
  if (!parsed.success) return inviteUnacknowledged(form);
  if ('refusal' in parsed.data)
    return {
      kind: 'refused',
      notice: invitationRefusalWords(parsed.data.refusal),
      ...kept(form),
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

/**
 * The answer was lost, so the invitation may exist: never say it failed.
 * Sending again could spend a second place.
 */
export const inviteUnacknowledged = (form: FormData): InviteFormState => ({
  kind: 'unacknowledged',
  notice:
    'We could not confirm it was sent. Check your invitations page before sending again.',
  ...kept(form),
});

export const inviteRejected = (form: FormData): InviteFormState => ({
  kind: 'refused',
  notice: 'Enter an email address, or create a link instead.',
  ...kept(form),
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
    case 'expired':
      return 'Expired';
  }
};
