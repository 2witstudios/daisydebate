import { sql } from 'drizzle-orm';
import { boolean, check, pgTable } from 'drizzle-orm/pg-core';
import { timestampColumn } from './columns';

/**
 * Web's floor governance (LAUNCH-7, ADR 0943): one instant every live web
 * process pushes forward each second. Past it, the media worker's floor guard
 * closes every open microphone. The last lapse a renewal came back from is
 * kept, because a Round that ran through it is held from its start
 * (LAUNCH-8.1). No identifiers or personal data.
 */
export const mediaFloorGovernance = pgTable(
  'media_floor_governance',
  {
    singleton: boolean('singleton').primaryKey(),
    governedUntil: timestampColumn('governed_until').notNull(),
    /** When the last lapse began: the instant governance ran out. */
    lapsedFrom: timestampColumn('lapsed_from'),
    /** When a renewal ended that lapse. */
    lapsedTo: timestampColumn('lapsed_to'),
  },
  (t) => [
    check('media_floor_governance_singleton', sql`${t.singleton} = true`),
    check(
      'media_floor_governance_lapse',
      sql`(${t.lapsedFrom} is null) = (${t.lapsedTo} is null) and (${t.lapsedFrom} is null or ${t.lapsedFrom} < ${t.lapsedTo})`,
    ),
  ],
);
