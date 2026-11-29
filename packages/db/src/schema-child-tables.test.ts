import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { agentRuns } from './schema/agent-runs';
import { ballots } from './schema/ballots';
import { botProfiles } from './schema/bot-profiles';
import { documents } from './schema/documents';
import { roundCommands } from './schema/round-commands';
import { roundParticipants } from './schema/round-participants';
import { roundSegments } from './schema/round-segments';
import { usageReservations } from './schema/usage-reservations';
import { utterances } from './schema/utterances';
import { schemaRules as rules } from './schema.test-support';

setupRitewayBun();

describe('competitive schema child tables', () => {
  test('seats, segments, commands and ballots are keyed to their round', () => {
    assert({
      given: 'the round children',
      should:
        'declare seat uniqueness, the live-interval index, one principal, the digest CHECK and scoped immutable-freeze witness keys on ballots',
      actual: {
        participants: rules(roundParticipants),
        segments: rules(roundSegments),
        commands: rules(roundCommands),
        ballots: rules(ballots),
      },
      expected: {
        participants: {
          checks: [
            'round_participants_seat_kind_check',
            'round_participants_side_check',
            'round_participants_slot_check',
          ],
          indexes: [
            'round_participants_actor_idx',
            'round_participants_round_actor_idx',
            'unique round_participants_fixed_actor_unique',
            'unique round_participants_fixed_seat_unique',
            'unique round_participants_id_round_unique',
            'unique round_participants_rating_actor_unique',
          ],
          uniques: ['round_participants_assignment_identity_unique'],
          namedKeys: [],
        },
        segments: {
          checks: [
            'round_segments_duration_positive',
            'round_segments_returned_check',
            'round_segments_sequence_check',
            'round_segments_type_check',
          ],
          indexes: [
            'round_segments_started_idx',
            'unique round_segments_id_round_unique',
            'unique round_segments_key_unique',
            'unique round_segments_sequence_unique',
            'unique round_segments_single_open',
          ],
          uniques: [],
          namedKeys: [],
        },
        commands: {
          checks: [
            'round_commands_attendance_principal_check',
            'round_commands_digest_check',
            'round_commands_one_principal',
            'round_commands_result_is_object',
            'round_commands_type_check',
          ],
          indexes: [
            'round_commands_actor_idx',
            'round_commands_round_version_idx',
            'unique round_commands_finalization_reference',
            'unique round_commands_id_round_unique',
          ],
          uniques: [],
          namedKeys: [],
        },
        ballots: {
          checks: [
            'ballots_ballot_definition_complete',
            'ballots_citations_is_object',
            'ballots_daisy_definition_check',
            'ballots_decision_check',
            'ballots_feedback_is_object',
            'ballots_freeze_revision_positive',
            'ballots_ranking_check',
            'ballots_rubric_version_check',
            'ballots_scores_is_object',
            'ballots_speaker_ranks_check',
            'ballots_winner_check',
          ],
          indexes: [
            'ballots_ballot_definition_idx',
            'ballots_freeze_revision_idx',
            'ballots_judge_round_idx',
            'unique ballots_finalization_reference',
            'unique ballots_id_judge_unique',
            'unique ballots_judge_seat_unique',
          ],
          uniques: [],
          namedKeys: [
            'ballots_ballot_definition_fk',
            'ballots_freeze_revision_fk',
            'ballots_judge_round_fk',
            'ballots_judge_seat_fk',
            'ballots_round_fk',
          ],
        },
      },
    });
  });

  test('utterances, agent runs, reservations and documents carry the shared-model rules', () => {
    assert({
      given: 'the AI-on-the-model and document tables',
      should:
        'declare the witness keys, the run kind and usage CHECKs, the reservation uniqueness and the document owner rules',
      actual: {
        utterances: rules(utterances),
        runs: rules(agentRuns),
        reservations: rules(usageReservations),
        documents: rules(documents),
        bots: rules(botProfiles),
      },
      expected: {
        utterances: {
          checks: [
            'utterances_bot_phrase_check',
            'utterances_capture_metadata_check',
            'utterances_capture_pair_check',
            'utterances_sequence_check',
            'utterances_source_check',
            'utterances_text_length',
          ],
          indexes: [
            'unique utterances_bot_phrase_unique',
            'unique utterances_capture_clip_unique',
            'unique utterances_capture_position_unique',
            'unique utterances_segment_sequence_unique',
            'utterances_created_at_idx',
            'utterances_participant_idx',
            'utterances_participant_round_idx',
            'utterances_segment_round_idx',
          ],
          uniques: [],
          namedKeys: [
            'utterances_participant_round_fk',
            'utterances_segment_round_fk',
          ],
        },
        runs: {
          checks: [
            'agent_runs_configuration_snapshot_is_object',
            'agent_runs_kind_check',
            'agent_runs_usage_nonnegative',
          ],
          indexes: [
            'agent_runs_participant_kind_idx',
            'agent_runs_started_idx',
            'unique agent_runs_id_participant_unique',
          ],
          uniques: [],
          namedKeys: [],
        },
        reservations: {
          checks: [
            'usage_reservations_binding_check',
            'usage_reservations_count_check',
            'usage_reservations_kind_check',
            'usage_reservations_reserved_at_check',
            'usage_reservations_source_check',
            'usage_reservations_source_is_object',
            'usage_reservations_state_check',
            'usage_reservations_state_is_object',
          ],
          indexes: [
            'unique usage_reservations_actor_round_kind_unique',
            'unique usage_reservations_free_binding_unique',
            'usage_reservations_actor_day_idx',
            'usage_reservations_actor_source_idx',
            'usage_reservations_round_idx',
          ],
          uniques: [],
          namedKeys: [],
        },
        documents: {
          checks: [
            'documents_revision_positive',
            'documents_source_is_object',
            'documents_title_length',
          ],
          indexes: [
            'documents_listing_idx',
            'documents_owner_edited_idx',
            'documents_search_idx',
            'unique documents_saved_page_idx',
          ],
          uniques: [],
          namedKeys: ['documents_folder_fk'],
        },
        bots: {
          checks: ['bot_profiles_difficulty_check'],
          indexes: [],
          uniques: [],
          namedKeys: [],
        },
      },
    });
  });
});
