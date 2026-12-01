import { sql } from 'drizzle-orm';
import { check, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { timestampColumn } from './columns';
import { mediaSessions } from './media-sessions';

/**
 * Every span in which no capture worker held a media session's lease
 * (LAUNCH-8.9a, ADR 0973): from the instant its lease ran out, or the session
 * began if none was ever held, to the claim that ended it. Speech owed in a
 * lapse that no capture heard is the platform's loss, never a silent seat.
 * Written only by web's signed lease claim; no personal data.
 */
export const mediaCaptureLapses = pgTable(
  'media_capture_lapses',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => mediaSessions.id, { onDelete: 'cascade' }),
    lapsedFrom: timestampColumn('lapsed_from').notNull(),
    lapsedTo: timestampColumn('lapsed_to').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.lapsedFrom] }),
    check('media_capture_lapses_span', sql`${t.lapsedFrom} < ${t.lapsedTo}`),
  ],
);
