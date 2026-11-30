import { sql } from 'drizzle-orm';
import { check, pgTable } from 'drizzle-orm/pg-core';
import { timestampColumn } from './columns';

/**
 * Every span in which no web process governed (LAUNCH-8.1, ADR 0968): from
 * the instant web's floor governance ran out to the renewal that ended it.
 * Each is kept, because a Round that ran through any of them is held from its
 * start, and a Round may not be stepped between two close lapses. Written
 * only by the renewal; no identifiers or personal data.
 */
export const mediaFloorLapses = pgTable(
  'media_floor_lapses',
  {
    lapsedFrom: timestampColumn('lapsed_from').primaryKey(),
    lapsedTo: timestampColumn('lapsed_to').notNull(),
  },
  (t) => [
    check('media_floor_lapses_span', sql`${t.lapsedFrom} < ${t.lapsedTo}`),
  ],
);
