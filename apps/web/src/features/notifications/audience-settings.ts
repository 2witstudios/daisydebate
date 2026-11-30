import type { App } from '../../server/app';
import { readUnlessRefused } from '../../server/render-read';
import { spectatorClockAt } from '../spectating/spectator-clock';

const WATCH_HISTORY_ROWS = 50;

/**
 * What this account keeps of its notification choices, message requests and
 * watching, as Settings shows them; null for this render when the database
 * lane refused a read, so Settings leaves those sections out rather than
 * failing (ISSUE-1587).
 */
export const audienceSettingsOf = (
  {
    database,
    clock,
  }: {
    readonly database: Pick<
      App['database'],
      | 'readNotificationPreferences'
      | 'readNotificationPresentation'
      | 'listWatchHistory'
      | 'readMessageRequestPolicy'
    >;
    readonly clock: Pick<App['clock'], 'now'>;
  },
  userId: string,
) =>
  readUnlessRefused(async () => {
    const [preferences, presentation, history, messageRequestSetting] =
      await Promise.all([
        database.readNotificationPreferences({ userId }),
        database.readNotificationPresentation({ userId }),
        database.listWatchHistory({
          userId,
          clock: spectatorClockAt(clock.now()),
          limit: WATCH_HISTORY_ROWS,
        }),
        database.readMessageRequestPolicy({ userId }),
      ]);
    return { preferences, presentation, history, messageRequestSetting };
  }, null);
