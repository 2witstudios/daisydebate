import type { NotificationsStore } from '@daisy/db/stores/notifications';
import {
  DAY_MS,
  retentionAfter,
  type RetentionTarget,
} from '../../server/retention-target';

/** WATCH-12: a notification goes 90 days after it is read. */
export const notificationRetentionTarget = (
  database: Pick<NotificationsStore, 'purgeReadNotifications'>,
): RetentionTarget =>
  retentionAfter(
    'notifications',
    90 * DAY_MS,
    (batch) => database.purgeReadNotifications(batch),
    { maxBatches: 40 },
  );

/** LAUNCH-11: sent, failed and cancelled notification emails are kept 30 days. */
export const notificationEmailRetentionTarget = (
  database: Pick<NotificationsStore, 'purgeExpiredNotificationEmails'>,
): RetentionTarget =>
  retentionAfter('notification_emails', 30 * DAY_MS, (batch) =>
    database.purgeExpiredNotificationEmails(batch),
  );
