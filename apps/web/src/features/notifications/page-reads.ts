import { type NotificationsQuery } from './notifications';
import { readNotificationItems } from './read-notifications';
import { audienceSettingsOf } from './audience-settings';
import { requestApp } from '../../lib/page-reads';

/** This account's stored notifications, as its list reads them. */
export const requestNotifications = (
  userId: string,
  query: NotificationsQuery,
) =>
  readNotificationItems(requestApp().database, {
    userId,
    query,
    now: requestApp().clock.now(),
  });

/** What this account keeps of its notification choices and watching, each null when refused. */
export const requestAudienceSettings = (userId: string) =>
  audienceSettingsOf(requestApp(), userId);
