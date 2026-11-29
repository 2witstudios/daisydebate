import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { is } from 'drizzle-orm';
import {
  getTableConfig,
  PgTable,
  PgTimestamp,
  type PgColumn,
} from 'drizzle-orm/pg-core';
import { isAppError } from '@daisy/errors';

setupRitewayBun();

/**
 * Every table under `schema/`, discovered rather than listed, so a table
 * added later is held to the same column rules without editing this test.
 */
const tables = await (async () => {
  const found: PgTable[] = [];
  for (const file of new Bun.Glob('*.ts').scanSync(
    new URL('./schema/', import.meta.url).pathname,
  )) {
    if (file.endsWith('.test.ts')) continue;
    const module = (await import(`./schema/${file}`)) as Record<
      string,
      unknown
    >;
    for (const value of Object.values(module))
      if (is(value, PgTable)) found.push(value);
  }
  return found;
})();

const columnsOf = (predicate: (column: PgColumn) => boolean) =>
  tables.flatMap((table) => {
    const config = getTableConfig(table);
    return config.columns
      .filter(predicate)
      .map((column) => ({ name: `${config.name}.${column.name}`, column }));
  });

const refusal = (column: PgColumn, value: unknown) => {
  try {
    column.mapToDriverValue(value);
    return 'accepted';
  } catch (error) {
    return isAppError(error) ? error.code : 'untyped';
  }
};

describe('jsonb columns (ISSUE-24)', () => {
  test('every jsonb column declares its shape and refuses a non-object write with a typed error', () => {
    const jsonb = columnsOf((column) => column.getSQLType() === 'jsonb');
    assert({
      given: 'every jsonb column in the schema',
      should:
        'include the Room receipt and frozen config alongside every known JSON contract',
      actual: jsonb.map(({ name }) => name).sort(),
      expected: [
        'account_hosting_versions.coverage',
        'account_hosting_versions.subscription_evidence',
        'action_history.result',
        'agent_runs.configuration_snapshot',
        'ballot_definition_versions.definition',
        'ballot_screenings.released_text',
        'ballots.citations',
        'ballots.feedback',
        'ballots.ranking',
        'ballots.scores',
        'ballots.speaker_ranks',
        'billing_customers.synchronization',
        'billing_payment_observations.source',
        'billing_payment_observations.state',
        'billing_purchases.state',
        'billing_refund_actions.claim',
        'billing_refund_actions.state',
        'billing_subscriptions.evidence',
        'broadcasts.release_policy',
        'broadcasts.release_skips',
        'documents.source',
        'draws.inputs',
        'format_presets.config',
        'format_revisions.definition',
        'media_vendor_mutations.payload',
        'necessary_evidence.original_speaker',
        'operator_command_receipts.result',
        'outbox.payload',
        'pending_commands.expected',
        'pending_commands.payload',
        'privacy_jobs.billing_cleanup',
        'protection_levels.choice',
        'recording_processing_jobs.state',
        'recordings.eligibility',
        'recordings.lifecycle',
        'results.competition_record',
        'room_commands.result',
        'rooms.capture',
        'rooms.config',
        'rooms.execution_plan',
        'rooms.rules_snapshot',
        'round_analyses.work',
        'round_commands.result',
        'round_draw_private_inputs.inputs',
        'round_judging_attempts.diagnostic',
        'round_judging_jobs.case_map',
        'round_judging_jobs.first_ballot',
        'round_judging_jobs.pending_ballot',
        'round_resolution_draws.manifest',
        'round_transcript_freezes.capture_gaps',
        'rounds.capture',
        'rounds.judging',
        'rounds.ranking',
        'rounds.resolution_evidence',
        'rounds.room_config_snapshot',
        'rounds.rules_snapshot',
        'rounds.runtime_state',
        'rounds.seat_draw',
        'season_standing_rules.rule',
        'settings.value',
        'tournament_capture_admissions.admission',
        'tournament_rating_snapshots.snapshot',
        'tournament_sponsorship_versions.authority',
        'usage_reservations.source',
        'usage_reservations.state',
      ],
    });
    assert({
      given: 'a bare string, a number, an array and null bound to each',
      should:
        'fail with an AppError VALIDATION before reaching the driver — null too, unless the column is the nullable form that passes it through',
      actual: jsonb.map(({ name, column }) => ({
        name,
        refusals: ['x', 1, [], null].map((value) => refusal(column, value)),
      })),
      expected: jsonb.map(({ name }) => ({
        name,
        refusals:
          name === 'ballot_screenings.released_text' ||
          name === 'ballots.feedback' ||
          name === 'ballots.ranking' ||
          name === 'ballots.speaker_ranks' ||
          name === 'ballots.scores' ||
          name === 'rounds.ranking' ||
          name === 'rounds.judging' ||
          name === 'ballots.citations' ||
          name === 'necessary_evidence.original_speaker' ||
          name === 'billing_refund_actions.claim' ||
          name === 'privacy_jobs.billing_cleanup' ||
          name === 'round_judging_attempts.diagnostic' ||
          name === 'documents.source' ||
          name === 'rooms.capture' ||
          name === 'rounds.capture' ||
          name === 'round_judging_jobs.case_map' ||
          name === 'round_judging_jobs.first_ballot' ||
          name === 'round_judging_jobs.pending_ballot'
            ? ['VALIDATION', 'VALIDATION', 'VALIDATION', 'accepted']
            : ['VALIDATION', 'VALIDATION', 'VALIDATION', 'VALIDATION'],
      })),
    });
  });
});

describe('timestamp columns', () => {
  test('every timestamp is timestamptz mapped to Date through the one helper', () => {
    const timestamps = columnsOf((column) =>
      column.getSQLType().startsWith('timestamp'),
    );
    assert({
      given: 'every timestamp column in the schema',
      should: 'be timestamp with time zone in date mode',
      actual: timestamps
        .filter(
          ({ column }) =>
            !(
              is(column, PgTimestamp) &&
              column.getSQLType() === 'timestamp with time zone'
            ),
        )
        .map(({ name }) => name),
      expected: [],
    });
  });
});

describe('the one timestamp helper', () => {
  test('no schema file but columns.ts builds a timestamp column itself', async () => {
    const directory = new URL('./schema/', import.meta.url).pathname;
    const handRolled: string[] = [];
    for (const file of new Bun.Glob('*.ts').scanSync(directory))
      if (
        file !== 'columns.ts' &&
        /\btimestamp\(/.test(await Bun.file(`${directory}${file}`).text())
      )
        handRolled.push(file);
    assert({
      given: 'every schema file',
      should: 'build timestamps only through timestampColumn and its recipes',
      actual: handRolled.sort(),
      expected: [],
    });
  });
});
