import type { App } from '../../server/app';
import { readUnlessRefused } from '../../server/render-read';
import { spectatorClockAt } from '../spectating/spectator-clock';

const WATCH_HISTORY_ROWS = 50;

/**
 * What this account keeps of its notification choices, message requests and
 * watching, as Settings shows them, one section each. A read the database
 * lane refused leaves only its own section null for this render, so Settings
 * shows the rest rather than failing (ISSUE-1587).
 */
export const audienceSettingsOf = async (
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
) => {
  const [notifications, history, messageRequestSetting] = await Promise.all([
    // Each notification read is refused on its own, so a refusal of one
    // never hides a real failure of the other.
    Promise.all([
      readUnlessRefused(
        () => database.readNotificationPreferences({ userId }),
        null,
      ),
      readUnlessRefused(
        () => database.readNotificationPresentation({ userId }),
        null,
      ),
    ]).then(([preferences, presentation]) =>
      preferences !== null && presentation !== null
        ? { preferences, presentation }
        : null,
    ),
    readUnlessRefused(
      () =>
        database.listWatchHistory({
          userId,
          clock: spectatorClockAt(clock.now()),
          limit: WATCH_HISTORY_ROWS,
        }),
      null,
    ),
    readUnlessRefused(
      () => database.readMessageRequestPolicy({ userId }),
      null,
    ),
  ]);
  return { notifications, history, messageRequestSetting };
};
