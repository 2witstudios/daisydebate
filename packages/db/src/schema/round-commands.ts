import { listedWord } from '../lifecycle-sql';
import { acceptedCommandColumns } from './command-columns';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { actors } from './actors';
import { jsonbIsObject, oneOf } from './columns';
import { rounds } from './rounds';

/** The legal operations on a running round (ADR 0058 §6). */
export const roundCommandTypes = [
  /** Issued only before ADR 0104: its rows stay as history. */
  'start',
  'strike_resolution',
  'start_prep',
  /** Taking back prep called during the previous segment (INTX-2). */
  'cancel_prep',
  'start_speech',
  'yield',
  /** Issued only before points of information replaced it (INTX-16): its rows stay as history. */
  'interrupt',
  /** Issued only before interjections replaced them (INTJ-12): their rows stay as history. */
  'offer_poi',
  'withdraw_poi',
  'accept_poi',
  'decline_poi',
  'end_poi',
  /** Every kind of interjection: a point, a bench question, a raised hand (INTJ-3). */
  'request_floor',
  'withdraw_request',
  'grant_floor',
  'decline_requests',
  'end_interjection',
  'forfeit',
  /** A competitor leaving a Round no forfeit ends (TAB-6.8). */
  'leave',
  'complete',
  'submit_ballot',
  /** Internal authorized assignment and source lifecycle commands (DEC417). */
  'change_judge',
  'stop',
  'void_source',
  'check_in',
  'adjudicate',
] as const;

/**
 * Durable command idempotency and audit (ADR 0029, ADR 0058): the
 * protocol `commandId` keys the row, the payload digest detects a retry
 * with a different body, and `result` is replayed to the caller. A dedupe
 * record, not event sourcing. Exactly one principal is set: an actor or a
 * service. The log records the legal action, not the mechanism that
 * triggered it.
 */
export type RoundCommandType = (typeof roundCommandTypes)[number];

export const roundCommands = pgTable(
  'round_commands',
  {
    commandId: text('command_id').primaryKey(),
    roundId: text('round_id')
      .notNull()
      .references(() => rounds.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => actors.id, {
      onDelete: 'restrict',
    }),
    serviceId: text('service_id'),
    ...acceptedCommandColumns<typeof roundCommandTypes>(),
  },
  (table) => [
    uniqueIndex('round_commands_id_round_unique').on(
      table.commandId,
      table.roundId,
    ),
    uniqueIndex('round_commands_finalization_reference').on(
      table.commandId,
      table.roundId,
      table.resultingVersion,
    ),
    index('round_commands_round_version_idx').on(
      table.roundId,
      table.resultingVersion,
    ),
    index('round_commands_actor_idx').on(table.actorId),
    jsonbIsObject('round_commands', table.result),
    check(
      'round_commands_one_principal',
      sql`(${table.actorId} is null) <> (${table.serviceId} is null)`,
    ),
    check(
      'round_commands_digest_check',
      sql`${table.payloadDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check('round_commands_type_check', oneOf(table.type, roundCommandTypes)),
    check(
      'round_commands_attendance_principal_check',
      sql`${table.type} <> ${listedWord(roundCommandTypes, 'adjudicate')} or (${table.actorId} is null and ${table.serviceId} ~ '^round-attendance:[a-z0-9]{24}$')`,
    ),
  ],
);
