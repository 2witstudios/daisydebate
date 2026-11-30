import { MEMBER_INVITATION_DAYS } from '@daisy/protocol/member-invitation';
import { renderEmailLayout } from '../mail/layout';

/**
 * A member's invitation (LAUNCH-13.2). It names the inviter by public
 * username only and links to Daisy's own sign-in, never a secret: only this
 * address can accept it, so forwarding it grants nothing.
 */
export function renderMemberInvitation(input: {
  readonly inviter: string;
  readonly url: string;
}) {
  return renderEmailLayout({
    subject: `@${input.inviter} invited you to debate on Daisy`,
    preheader: `@${input.inviter} saved you a place on Daisy Debate.`,
    eyebrow: 'Invitation',
    headline: `@${input.inviter} invited you to Daisy.`,
    paragraphs: [
      `Daisy Debate is open by invitation, and @${input.inviter} invited you. Sign in with this email address, finish the age and Terms steps, then accept the invitation to debate them.`,
      `The invitation lasts ${MEMBER_INVITATION_DAYS} days.`,
    ],
    linkLabel: 'Accept the invitation',
    url: input.url,
    footerNote:
      'You received this because a Daisy Debate member entered your email address. Only this address can accept it, and forwarding it grants no access. If you ignore it, nothing happens and this invitation is not sent again.',
  });
}
