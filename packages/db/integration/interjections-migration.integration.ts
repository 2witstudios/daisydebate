import { SQL } from 'bun';
import { afterAll } from 'bun:test';
import { createId } from '@paralleldrive/cuid2';
import { assert, test } from 'riteway/bun';
import { Fixture } from './constraint-helpers';
import {
  foundationDefinition,
  validConfig,
  validRules,
} from './round-fixtures';
import { daisyOrganizationId } from '../src/daisy-reference';
import { casualTemplates } from '../src/catalog-casual';
import {
  ddlTimeoutMs,
  scratchDatabase,
} from './scratch-migrations.test-support';
import { integrationSuite } from './suite.test-support';

const migration = '20261129200038_interjections';
const { databaseUrl } = integrationSuite();
const scratch = scratchDatabase(databaseUrl, 'interjections');
afterAll(() => scratch.drop());

/** ADR 0936's stored point of information: its timings, its bounds. */
const timings = {
  protectedStartMs: 60_000,
  protectedEndMs: 45_000,
  maxDurationMs: 20_000,
  offerLapseMs: 12_000,
};
const bounds = {
  protectedStartMs: { min: 0, max: 120_000 },
  protectedEndMs: { min: 0, max: 120_000 },
  maxDurationMs: { min: 5_000, max: 30_000 },
  offerLapseMs: { min: 5_000, max: 30_000 },
};
/** The same point, as an interjection: the lapse renamed, a 5 s cooldown added. */
const poiTimings = {
  maxDurationMs: 20_000,
  protectedStartMs: 60_000,
  protectedEndMs: 45_000,
  requestLapseMs: 12_000,
  requestCooldownMs: 5_000,
};
const poiStructure = {
  kind: 'poi',
  from: 'other-side',
  in: 'one-speaker-speeches',
  except: [],
  grant: 'speaker',
  clock: 'runs',
};

const without = (value: Readonly<Record<string, unknown>>, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([one]) => one !== key));
/** The shapes PR #936 stored, built from today's fixtures. */
const oldDefinition = (pointsOfInformation: unknown) => ({
  ...foundationDefinition,
  configurable: {
    ...foundationDefinition.configurable,
    interaction: {
      ...without(
        foundationDefinition.configurable.interaction,
        'interjections',
      ),
      pointsOfInformation,
    },
  },
});
const oldConfig = (pointsOfInformation: unknown) => ({
  ...without(validConfig, 'interjections'),
  pointsOfInformation,
});
const oldRules = (pointsOfInformation: unknown) => ({
  ...validRules,
  interaction: {
    ...without(validRules.interaction, 'interjections'),
    pointsOfInformation,
  },
});
const oldCheckpoint = (point: unknown) => ({
  version: 2,
  prep_consumed_ms: { affirmative: 12_000, negative: 0 },
  prep: { phase: 'idle' },
  point_of_information: point,
  incident: { phase: 'none' },
  start_gate: null,
  clock_stops: [],
});

test(
  `${migration}: every stored point of information becomes an interjection, and the templates gain benches, BP and a moot court`,
  async () => {
    await scratch.create();
    await scratch.migrate((folder) => folder < migration);
    const sql = new SQL(scratch.url, { max: 1 });
    const fixture = new Fixture(sql);
    try {
      const offering = await fixture.format(oldDefinition(bounds) as never);
      const forbidding = await fixture.format(oldDefinition(null) as never);
      for (const [formatId, setting] of [
        [offering, { enabled: true, ...timings }],
        [forbidding, null],
      ] as const)
        await sql.unsafe(
          `insert into format_presets (format_id, version, format_version, config, approved_at)
           values ($1, 1, 1, $2::jsonb, statement_timestamp())`,
          [formatId, oldConfig(setting)],
        );
      const host = await fixture.actor();
      const room = await fixture.room(host, offering, {
        config: oldConfig({ enabled: true, ...timings }),
        rules_snapshot: oldRules({ allowed: true, ...timings }),
      });
      const [one, two] = [createId(), createId()];
      const offered = await fixture.round({
        format_id: offering,
        room_config_snapshot: oldConfig({ enabled: true, ...timings }),
        rules_snapshot: oldRules({ allowed: true, ...timings }),
        runtime_state: oldCheckpoint({
          phase: 'offered',
          offers: [
            { participant_id: one, offered_at: '2026-11-29T10:00:00.000Z' },
            { participant_id: two, offered_at: '2026-11-29T10:00:02.000Z' },
          ],
        }),
      });
      const speaking = await fixture.round({
        format_id: offering,
        room_config_snapshot: oldConfig({ enabled: false }),
        rules_snapshot: oldRules({ allowed: false }),
        runtime_state: oldCheckpoint({
          phase: 'speaking',
          holder_participant_id: one,
          accepted_at: '2026-11-29T10:01:00.000Z',
        }),
      });
      const quiet = await fixture.round({
        format_id: forbidding,
        runtime_state: oldCheckpoint({ phase: 'none' }),
      });
      const setting = createId();
      await fixture.insert('settings', {
        id: setting,
        scope_kind: 'organization',
        organization_id: daisyOrganizationId,
        key: 'room.floor',
        hold: 'default',
        value: {
          pointsOfInformation: { enabled: false },
          yielding: { allowed: true, returnsTime: true },
        },
      });

      await scratch.migrate(() => true);

      const definitions =
        await sql`select format_id, definition #> '{configurable,interaction}' as interaction from format_revisions where format_id in ${sql([offering, forbidding])}`;
      const presets =
        await sql`select format_id, config -> 'interjections' as interjections, config ? 'pointsOfInformation' as stale from format_presets where format_id in ${sql([offering, forbidding])}`;
      const [roomRow] =
        await sql`select config -> 'interjections' as config, rules_snapshot #> '{interaction,interjections}' as rules from rooms where id = ${room}`;
      const rounds =
        await sql`select id, room_config_snapshot -> 'interjections' as config, rules_snapshot #> '{interaction,interjections}' as rules, runtime_state from rounds where id in ${sql([offered, speaking, quiet])}`;
      const [settingRow] =
        await sql`select value from settings where id = ${setting}`;
      const byFormat = (rows: readonly Record<string, unknown>[], id: string) =>
        rows.find((row) => row.format_id === id);
      const byRound = (id: string) =>
        rounds.find((row: { id: string }) => row.id === id);
      const checkpoint = (id: string) => {
        const state = byRound(id).runtime_state;
        return {
          interjection: state.interjection,
          cooldowns: state.request_cooldowns,
          stale: 'point_of_information' in state,
          consumed: state.prep_consumed_ms,
        };
      };
      assert({
        given:
          'definitions offering and forbidding points of information, their presets, a Room taking them, two Rounds and a league floor setting',
        should:
          'offer the point as the first interjection within its stored bounds, take it with its timings and a 5 s cooldown, and decline or offer nothing where it was declined or forbidden',
        actual: {
          offering: byFormat(definitions, offering)?.interaction,
          forbidding: byFormat(definitions, forbidding)?.interaction,
          presets: [
            byFormat(presets, offering)?.interjections,
            byFormat(presets, forbidding)?.interjections,
            presets.some((row: { stale: boolean }) => row.stale),
          ],
          room: roomRow,
          offered: [byRound(offered).config, byRound(offered).rules],
          speaking: [byRound(speaking).config, byRound(speaking).rules],
          setting: settingRow.value,
        },
        expected: {
          offering: {
            ...without(
              foundationDefinition.configurable.interaction,
              'interjections',
            ),
            interjections: [
              {
                ...poiStructure,
                maxDurationMs: bounds.maxDurationMs,
                protectedStartMs: bounds.protectedStartMs,
                protectedEndMs: bounds.protectedEndMs,
                requestLapseMs: bounds.offerLapseMs,
                requestCooldownMs: { min: 0, max: 30_000 },
              },
            ],
          },
          forbidding: {
            ...without(
              foundationDefinition.configurable.interaction,
              'interjections',
            ),
            interjections: [],
          },
          presets: [[{ kind: 'poi', enabled: true, ...poiTimings }], [], false],
          room: {
            config: [{ kind: 'poi', enabled: true, ...poiTimings }],
            rules: [{ ...poiStructure, ...poiTimings }],
          },
          offered: [
            [{ kind: 'poi', enabled: true, ...poiTimings }],
            [{ ...poiStructure, ...poiTimings }],
          ],
          speaking: [[{ kind: 'poi', enabled: false }], []],
          setting: {
            interjections: [{ kind: 'poi', enabled: false }],
            yielding: { allowed: true, returnsTime: true },
          },
        },
      });
      assert({
        given:
          'live checkpoints with two offers standing, a point being given, and nothing',
        should:
          'keep the offers as requests in their order, the point as a speaking interjection with an empty queue, start no cooldown and keep the prep spend',
        actual: [checkpoint(offered), checkpoint(speaking), checkpoint(quiet)],
        expected: [
          {
            interjection: {
              phase: 'requested',
              requests: [
                {
                  participant_id: one,
                  kind: 'poi',
                  requested_at: '2026-11-29T10:00:00.000Z',
                },
                {
                  participant_id: two,
                  kind: 'poi',
                  requested_at: '2026-11-29T10:00:02.000Z',
                },
              ],
            },
            cooldowns: [],
            stale: false,
            consumed: { affirmative: 12_000, negative: 0 },
          },
          {
            interjection: {
              phase: 'speaking',
              holder_participant_id: one,
              kind: 'poi',
              granted_at: '2026-11-29T10:01:00.000Z',
              queue: [],
            },
            cooldowns: [],
            stale: false,
            consumed: { affirmative: 12_000, negative: 0 },
          },
          {
            interjection: { phase: 'none' },
            cooldowns: [],
            stale: false,
            consumed: { affirmative: 12_000, negative: 0 },
          },
        ],
      });
      const catalog =
        await sql`select format_id, definition from format_revisions where format_id in ('four-team', 'british-parliamentary', 'moot-court') order by format_id`;
      const expected = (id: string) =>
        casualTemplates.find((format) => format.id === id)?.definition;
      assert({
        given: 'the catalog after the migration',
        should:
          'seat the four teams on two benches and hold British Parliamentary and the moot court exactly as the catalog declares them',
        actual: Object.fromEntries(
          catalog.map((row: { format_id: string; definition: unknown }) => [
            row.format_id,
            row.definition,
          ]),
        ),
        expected: {
          'british-parliamentary': expected('british-parliamentary'),
          'four-team': expected('four-team'),
          'moot-court': expected('moot-court'),
        },
      });
    } finally {
      await sql.close();
    }
  },
  ddlTimeoutMs,
);
