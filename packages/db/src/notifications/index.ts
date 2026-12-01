import type { DatabaseEventSink } from '../instrumented';
import { notificationEmailOperations } from './emails';
import { notificationInboxOperations } from './inbox';
import { notificationPreferenceOperations } from './preferences';
import { notificationPresentationOperations } from './presentation';
import { watchNotificationOperations } from './watch-fanout';
import type { TxSource } from '../tx';

export { type InboxRow } from './inbox';
export { type NotificationEmailDelivery } from './emails';
export { oweNotifications } from './owe';
export { notificationPrivacyAdopter } from './privacy';

/**
 * Notifications (WATCH-12, ADR 0124, ADR 0144): the inbox, choices and
 * presentation, Watch's fan-out and one email per emailed moment (LAUNCH-11).
 */
export const notificationOperations = (deps: {
  readonly database: TxSource;
  readonly eventSink?: DatabaseEventSink | undefined;
}) => ({
  ...watchNotificationOperations(deps),
  ...notificationInboxOperations(deps),
  ...notificationPreferenceOperations(deps),
  ...notificationPresentationOperations(deps),
  ...notificationEmailOperations(deps),
});
