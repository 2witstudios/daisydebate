import { listedWord } from '../lifecycle-sql';
import {
  betaAccessProvenances,
  betaAccessStates,
} from '@daisy/protocol/beta-access';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAtColumn, oneOf, timestampColumn } from './columns';
import { users } from './users';

/**
 * An account's beta access (ADR 0075): one typed row per account that
 * claimed a username, created in the claim's transaction. Erasure deletes
 * the row, so a tombstone has no beta state. `revision` is the expected
 * revision operator commands carry.
 */
export const accountBetaAccess = pgTable(
  'account_beta_access',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    state: text('state').$type<(typeof betaAccessStates)[number]>().notNull(),
    revision: integer('revision').notNull().default(1),
    requestedAt: timestampColumn('requested_at').notNull(),
    decidedAt: timestampColumn('decided_at'),
    provenance: text('provenance')
      .$type<(typeof betaAccessProvenances)[number]>()
      .notNull(),
  },
  (table) => [
    check(
      'account_beta_access_state_check',
      oneOf(table.state, betaAccessStates),
    ),
    check(
      'account_beta_access_provenance_check',
      oneOf(table.provenance, betaAccessProvenances),
    ),
    check('account_beta_access_revision_positive', sql`${table.revision} > 0`),
    check(
      'account_beta_access_decided_check',
      sql`(${table.state} = ${listedWord(betaAccessStates, 'pending')}) = (${table.decidedAt} is null)`,
    ),
    index('account_beta_access_listing_idx').on(
      table.state,
      table.requestedAt,
      table.userId,
    ),
  ],
);

/**
 * The participant-side beta access audit (ADR 0075): append-only. The
 * runtime role may insert and read but never update or delete it.
 * `principal` is `signup`, `migration:<name>`, `operator:<service>/<ref>` or
 * `invitation:<member invitation id>` (an accepted member invitation, LAUNCH-13)
 * or `club:<organisation id>` (a paid club admitting its manager, ADR 0974).
 * Every beta foreign key cascades only because no production path deletes a
 * `users` row (erasure tombstones it, ADR 0029); test cleanups do.
 */
export const accountAccessEvents = pgTable(
  'account_access_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    commandId: text('command_id'),
    fromState: text('from_state').$type<(typeof betaAccessStates)[number]>(),
    toState: text('to_state')
      .$type<(typeof betaAccessStates)[number]>()
      .notNull(),
    revision: integer('revision').notNull(),
    principal: text('principal').notNull(),
    createdAt: createdAtColumn(),
  },
  (table) => [
    check(
      'account_access_events_from_check',
      sql`${table.fromState} is null or ${oneOf(table.fromState, betaAccessStates)}`,
    ),
    check(
      'account_access_events_to_check',
      oneOf(table.toState, betaAccessStates),
    ),
    check(
      'account_access_events_principal_check',
      sql`${table.principal} ~ '^(signup|migration:[a-z0-9_]+|operator:[a-z0-9-]+/[a-z0-9]{24}|invitation:[a-z0-9]{24}|club:[a-z0-9]{24})$'`,
    ),
    index('account_access_events_user_idx').on(table.userId, table.createdAt),
    // A club's seat admissions are counted by principal under its lock (ADR 0977).
    index('account_access_events_principal_idx').on(table.principal),
  ],
);
