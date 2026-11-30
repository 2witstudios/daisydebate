import { sql } from 'drizzle-orm';
import { boolean, check, pgTable } from 'drizzle-orm/pg-core';
import { timestampColumn } from './columns';

/**
 * Web's floor governance (LAUNCH-7, ADR 0943): one instant every live web
 * process pushes forward each second. Past it, the media worker's floor guard
 * closes every open microphone. No identifiers or personal data.
 */
export const mediaFloorGovernance = pgTable(
  'media_floor_governance',
  {
    singleton: boolean('singleton').primaryKey(),
    governedUntil: timestampColumn('governed_until').notNull(),
  },
  (t) => [
    check('media_floor_governance_singleton', sql`${t.singleton} = true`),
  ],
);
