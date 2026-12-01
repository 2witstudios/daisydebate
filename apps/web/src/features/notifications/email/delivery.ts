import type { NotificationsStore } from '@daisy/db/stores/notifications';
import type { EmailedNotificationKind } from '@daisy/protocol/notifications';
import type { EmailMessage } from '../../mail/types';
import {
  createAwayMailDelivery,
  type AwayMailSpent,
  type AwayMailValue,
} from './away-mail';
import { renderNotificationEmail } from './templates';

type Store = Pick<
  NotificationsStore,
  | 'claimNotificationEmails'
  | 'readNotificationEmailDelivery'
  | 'settleNotificationEmail'
  | 'postponeNotificationEmail'
>;

type Access = Parameters<Store['readNotificationEmailDelivery']>[1];

/** The member an email is for, as the offer read names them. */
type Member = { readonly userId: string; readonly actorId: string };

/**
 * How much each emailed moment matters, for the daily ceiling (LAUNCH-11):
 * a seat is the last to be withheld, the Premium offer the first.
 */
const notificationMailValue = (
  kind: EmailedNotificationKind,
): AwayMailValue => {
  switch (kind) {
    case 'room_invitation':
    case 'tournament_room_ready':
    case 'tournament_judge_invited':
      return 'seat';
    case 'friend_request_received':
    case 'dm_request':
    case 'member_invitation_accepted':
      return 'social';
    case 'round_decision_released':
    case 'tournament_results_released':
    case 'tournament_entry_answered':
      return 'result';
    case 'premium_trial_used':
      return 'offer';
  }
};

/**
 * Sends the notification emails that are due (LAUNCH-11), through the one
 * away-mail loop: one moment each, in its own words, with one button to its
 * own screen. A trial-used email goes only while ADR 0941's offer still
 * stands for its member (`offerStands`): one who bought Premium meanwhile,
 * or whose read fails, is sent nothing.
 */
export function createNotificationEmailDelivery(input: {
  readonly store: Store;
  readonly access: Access;
  /** ADR 0941's trial-used offer for this member and Round, read now. */
  readonly offerStands: (member: Member, roundId: string) => Promise<boolean>;
  /** The member's away mail sent and held elsewhere, for the ceiling. */
  readonly spentSince: (spent: {
    readonly userId: string;
    readonly since: string;
    readonly except: readonly string[];
  }) => Promise<AwayMailSpent>;
  readonly deliver: (message: EmailMessage) => Promise<'sent' | 'suppressed'>;
  /** Whether the member is in Daisy now; unknown should be false. */
  readonly isOnline: (actorId: string) => Promise<boolean>;
  readonly appUrl: string;
  readonly unsubscribeSubkey: string;
  readonly nextToken: () => string;
  readonly now: () => string;
  /** A job that could not be decided: logged by code, raw only to the reporter. */
  readonly failed: (error: unknown) => void;
}) {
  const { store, access, offerStands, ...edges } = input;
  return createAwayMailDelivery({
    ...edges,
    claim: (claim) => store.claimNotificationEmails(claim),
    read: async (id) => {
      const read = await store.readNotificationEmailDelivery(id, access);
      if (
        read.kind === 'send' &&
        read.item.kind === 'premium_trial_used' &&
        !(await offerStands(
          { userId: read.userId, actorId: read.actorId },
          read.item.roundId,
        ).catch(() => false))
      )
        return { kind: 'cancel', errorCode: 'not-owed' } as const;
      return read;
    },
    value: (read) => notificationMailValue(read.item.kind),
    render: (read, unsubscribeUrl) =>
      renderNotificationEmail({
        item: read.item,
        appUrl: input.appUrl,
        unsubscribeUrl,
      }),
    settle: (held) => store.settleNotificationEmail(held),
    postpone: (held) => store.postponeNotificationEmail(held),
  });
}
