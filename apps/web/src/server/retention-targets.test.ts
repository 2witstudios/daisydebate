import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { fixedClock } from '@daisy/clock';
import { createRetentionSweep } from './retention-sweep';
import { retentionTargets } from './retention-targets.test-support';
import { createRecordingLogger } from './test-loggers.test-support';

setupRitewayBun();

type Instant = { readonly now: string; readonly limit: number };

// ISSUE-8 AC5 / AUTH-7.5: the production target list's shape and windows,
// split from retention-sweep.test.ts (the sweep's own run behaviour) to
// stay under the file's line budget.
const now = '2026-09-20T12:00:00.000Z';

const recorder = () => {
  const { recorded: logged, logger } = createRecordingLogger();
  return { logged, logger };
};

describe('retention targets', () => {
  const purges = () => {
    const calls: Record<string, Array<{ before: string; limit: number }>> = {};
    const record =
      (name: string) => async (input: { before: string; limit: number }) => {
        (calls[name] ??= []).push({ before: input.before, limit: input.limit });
        return 0;
      };
    const sweeps: number[] = [];
    return {
      calls,
      sweeps,
      database: {
        purgeExpiredVerifications: record('verification'),
        purgeExpiredFlagOverrides: record('flag_overrides'),
        purgeExpiredFlagEvidence: record('flag_evidence'),
        purgeExpiredChallenges: ({ now, limit }: Instant) =>
          record('challenges')({ before: now, limit }),
        purgeErasedModeration: record('moderation'),
        purgeClosedReports: ({ now, limit }: Instant) =>
          record('reports')({ before: now, limit }),
        purgeExpiredOutboxEvents: record('outbox'),
        purgeExpiredEmailDeliveryEvents: record('email_delivery_event'),
        purgeExpiredEmailDeliveries: record('email_delivery'),
        purgeExpiredLeagueRequests: record('league_requests'),
        purgeExpiredSupportMessages: record('support_messages'),
        purgeEndedMediaReleaseRequests: record('media_release_requests'),
        purgeWithdrawnMediaReleases: record('media_releases'),
        purgeExpiredMailIntents: record('mail_intents'),
        purgeLapsedClubSeatInvitations: record('club_seat_invitations'),
        purgeLapsedMemberInvitations: record('member_invitations'),
        purgeExpiredSessions: record('session'),
        purgeExpiredProvisionalUsers: record('provisional_user'),
        expireGuardianRequests: async (limit: number) =>
          record('child_account_requests')({ before: now, limit }),
        purgeExpiredRoomCommands: record('room_commands'),
        purgeExpiredRoundCommands: record('round_commands'),
        purgeExpiredRoundCheckInAttempts: record('round_check_in_attempts'),
        purgeExpiredServiceInstances: record('service_instances'),
        purgeExpiredAvailabilitySamples: record('availability_samples'),
        purgeExpiredUtterances: record('utterances'),
        clearExpiredPendingBallots: record('pending_ballots'),
        clearExpiredJudgingStages: record('judging_stages'),
        purgeExpiredRoundAnalyses: record('round_analyses'),
        purgeExpiredSocialDeclines: record('social_declines'),
        purgeExpiredSocialRequests: record('social_requests'),
        purgeReadNotifications: record('notifications'),
        purgeExpiredMessagingUnreadEmails: record('messaging_unread_emails'),
        purgeExpiredNotificationEmails: record('notification_emails'),
        purgeEndedRoomInvitations: record('room_invitations'),
        purgeExpiredWatchHistory: record('watch_history'),
        purgeExpiredSpectatorChat: record('spectator_chat'),
        purgeExpiredRoundFloorReceipts: record('round_floor_receipts'),
        purgeExpiredRoundFloorMessages: record('round_floor_messages'),
        purgeExpiredRoundFloorReadStates: record('round_floor_read_states'),
        purgeExpiredRoomCommunityReceipts: record('room_chat_receipts'),
        purgeExpiredRoomCommunityMessages: record('room_chat_messages'),
        purgeExpiredRoomCommunityReadStates: record('room_chat_read_states'),
        purgeExpiredAudienceReactions: record('audience_reactions'),
      },
      redis: {
        sweepOnlinePresence: async (limit: number) => {
          sweeps.push(limit);
          return 0;
        },
      },
    };
  };

  test('Room chat retention drains receipts before reply leaves with the Room-end window', async () => {
    const { calls, database, redis } = purges();
    const targets = retentionTargets({
      database,
      redis,
    }).filter((target) => target.name.startsWith('retention.room_chat_'));
    for (const target of targets)
      await target.purge({ now, limit: target.batchSize });
    assert({
      given: 'the scheduled production retention targets',
      should:
        'drain Room chat receipts, messages and reader state in order, each bounded and cut off 180 days before now',
      actual: [targets.map((target) => [target.name, target.batchSize]), calls],
      expected: [
        [
          ['retention.room_chat_receipts', 500],
          ['retention.room_chat_messages', 500],
          ['retention.room_chat_read_states', 500],
        ],
        {
          room_chat_receipts: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          room_chat_messages: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          room_chat_read_states: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
        },
      ],
    });
  });

  test('floor retention drains receipts before reply leaves with the Round-end window', async () => {
    const { calls, database, redis } = purges();
    const targets = retentionTargets({
      database,
      redis,
    }).filter((target) => target.name.startsWith('retention.round_floor_'));
    for (const target of targets)
      await target.purge({ now, limit: target.batchSize });
    assert({
      given: 'the scheduled production retention targets',
      should:
        'drain floor receipts, messages and reader state in order with bounded end-date cutoffs',
      actual: [targets.map((target) => [target.name, target.batchSize]), calls],
      expected: [
        [
          ['retention.round_floor_receipts', 500],
          ['retention.round_floor_messages', 500],
          ['retention.round_floor_read_states', 500],
        ],
        {
          round_floor_receipts: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          round_floor_messages: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          round_floor_read_states: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
        },
      ],
    });
  });

  test('prunes each store with its own retention window and batch bounds', async () => {
    const { calls, sweeps, database, redis } = purges();
    const targets = retentionTargets({
      database,
      redis,
    });
    const { logger } = recorder();
    await createRetentionSweep({
      targets,
      clock: fixedClock(now),
      logger,
    }).run();
    assert({
      given: 'the production targets and a clock at 2026-09-20T12:00Z',
      should:
        'purge verification, session and outbox rows past 24 hours, email rows past 30 days, transcripts, pending judgments, round analyses, spectator chat and audience reactions past 180 days, spent decline blocks at their own expiry, social requests past the 24-hour budget window, and sweep the Redis online set, each in its own bounded batches',
      actual: {
        targets: targets.map(({ name, batchSize, maxBatches }) => ({
          name,
          batchSize,
          maxBatches,
        })),
        calls,
        sweeps,
      },
      expected: {
        targets: [
          { name: 'retention.flag_overrides', batchSize: 500, maxBatches: 20 },
          { name: 'retention.flag_evidence', batchSize: 500, maxBatches: 20 },
          { name: 'retention.verification', batchSize: 500, maxBatches: 20 },
          { name: 'retention.session', batchSize: 500, maxBatches: 20 },
          { name: 'retention.provisional_user', batchSize: 50, maxBatches: 20 },
          { name: 'retention.outbox', batchSize: 200, maxBatches: 200 },
          {
            name: 'retention.child_account_requests',
            batchSize: 200,
            maxBatches: 20,
          },
          { name: 'retention.room_commands', batchSize: 500, maxBatches: 20 },
          { name: 'retention.round_commands', batchSize: 500, maxBatches: 20 },
          { name: 'retention.utterances', batchSize: 500, maxBatches: 20 },
          {
            name: 'retention.round_check_in_attempts',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.service_instances',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.availability_samples',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.email_delivery_event',
            batchSize: 500,
            maxBatches: 20,
          },
          { name: 'retention.email_delivery', batchSize: 500, maxBatches: 20 },
          { name: 'retention.mail_intents', batchSize: 500, maxBatches: 20 },
          {
            name: 'retention.club_seat_invitations',
            batchSize: 500,
            maxBatches: 4,
          },
          { name: 'retention.league_requests', batchSize: 500, maxBatches: 20 },
          {
            name: 'retention.support_messages',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.media_release_requests',
            batchSize: 500,
            maxBatches: 4,
          },
          { name: 'retention.media_releases', batchSize: 500, maxBatches: 4 },
          { name: 'retention.pending_ballots', batchSize: 500, maxBatches: 20 },
          { name: 'retention.judging_stages', batchSize: 500, maxBatches: 20 },
          { name: 'retention.round_analyses', batchSize: 500, maxBatches: 20 },
          { name: 'retention.social_declines', batchSize: 500, maxBatches: 20 },
          { name: 'retention.social_requests', batchSize: 500, maxBatches: 20 },
          { name: 'retention.notifications', batchSize: 500, maxBatches: 40 },
          {
            name: 'retention.notification_emails',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.messaging_unread_emails',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.room_invitations',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.member_invitations',
            batchSize: 500,
            maxBatches: 20,
          },
          { name: 'retention.watch_history', batchSize: 1000, maxBatches: 20 },
          { name: 'retention.spectator_chat', batchSize: 1000, maxBatches: 20 },
          {
            name: 'retention.audience_reactions',
            batchSize: 1000,
            maxBatches: 20,
          },
          {
            name: 'retention.round_floor_receipts',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.round_floor_messages',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.round_floor_read_states',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.room_chat_receipts',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.room_chat_messages',
            batchSize: 500,
            maxBatches: 20,
          },
          {
            name: 'retention.room_chat_read_states',
            batchSize: 500,
            maxBatches: 20,
          },
          { name: 'retention.challenges', batchSize: 1000, maxBatches: 50 },
          { name: 'retention.reports', batchSize: 1000, maxBatches: 50 },
          { name: 'retention.moderation', batchSize: 1000, maxBatches: 50 },
          {
            name: 'retention.presence_online',
            batchSize: 1000,
            maxBatches: 50,
          },
        ],
        calls: {
          flag_overrides: [{ before: '2026-09-19T12:00:00.000Z', limit: 500 }],
          flag_evidence: [{ before: '2026-06-22T12:00:00.000Z', limit: 500 }],
          challenges: [{ before: '2026-09-20T12:00:00.000Z', limit: 1000 }],
          reports: [{ before: '2026-09-20T12:00:00.000Z', limit: 1000 }],
          moderation: [{ before: '2025-09-20T12:00:00.000Z', limit: 1000 }],
          verification: [{ before: '2026-09-19T12:00:00.000Z', limit: 500 }],
          session: [{ before: '2026-09-19T12:00:00.000Z', limit: 500 }],
          provisional_user: [{ before: '2026-09-19T12:00:00.000Z', limit: 50 }],
          child_account_requests: [{ before: now, limit: 200 }],
          room_commands: [{ before: '2026-09-19T12:00:00.000Z', limit: 500 }],
          round_commands: [{ before: '2026-09-19T12:00:00.000Z', limit: 500 }],
          round_check_in_attempts: [
            { before: '2026-09-19T12:00:00.000Z', limit: 500 },
          ],
          service_instances: [
            { before: '2026-09-19T12:00:00.000Z', limit: 500 },
          ],
          availability_samples: [
            { before: '2026-09-19T12:00:00.000Z', limit: 500 },
          ],
          outbox: [{ before: '2026-09-19T12:00:00.000Z', limit: 200 }],
          email_delivery_event: [
            { before: '2026-08-21T12:00:00.000Z', limit: 500 },
          ],
          email_delivery: [{ before: '2026-08-21T12:00:00.000Z', limit: 500 }],
          club_seat_invitations: [
            { before: '2026-08-21T12:00:00.000Z', limit: 500 },
          ],
          league_requests: [{ before: '2025-09-20T12:00:00.000Z', limit: 500 }],
          support_messages: [
            { before: '2025-09-20T12:00:00.000Z', limit: 500 },
          ],
          media_release_requests: [
            { before: '2026-08-21T12:00:00.000Z', limit: 500 },
          ],
          media_releases: [{ before: '2023-09-21T12:00:00.000Z', limit: 500 }],
          mail_intents: [{ before: '2026-08-21T12:00:00.000Z', limit: 500 }],
          utterances: [{ before: '2026-03-24T12:00:00.000Z', limit: 500 }],
          pending_ballots: [{ before: '2026-03-24T12:00:00.000Z', limit: 500 }],
          judging_stages: [{ before: '2026-03-24T12:00:00.000Z', limit: 500 }],
          round_analyses: [{ before: '2026-03-24T12:00:00.000Z', limit: 500 }],
          social_declines: [{ before: now, limit: 500 }],
          social_requests: [{ before: '2026-09-19T12:00:00.000Z', limit: 500 }],
          notifications: [{ before: '2026-06-22T12:00:00.000Z', limit: 500 }],
          messaging_unread_emails: [
            { before: '2026-08-21T12:00:00.000Z', limit: 500 },
          ],
          notification_emails: [
            { before: '2026-08-21T12:00:00.000Z', limit: 500 },
          ],
          room_invitations: [
            { before: '2026-08-21T12:00:00.000Z', limit: 500 },
          ],
          member_invitations: [
            { before: '2026-08-21T12:00:00.000Z', limit: 500 },
          ],
          watch_history: [{ before: '2025-09-20T12:00:00.000Z', limit: 1000 }],
          spectator_chat: [{ before: '2026-03-24T12:00:00.000Z', limit: 1000 }],
          audience_reactions: [
            { before: '2026-03-24T12:00:00.000Z', limit: 1000 },
          ],
          round_floor_receipts: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          round_floor_messages: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          round_floor_read_states: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          room_chat_receipts: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          room_chat_messages: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
          room_chat_read_states: [
            { before: '2026-03-24T12:00:00.000Z', limit: 500 },
          ],
        },
        sweeps: [1000],
      },
    });
  });

  test('an unusable clock fails every time-windowed target instead of throwing, and the Redis sweep still runs', async () => {
    const { calls, sweeps, database, redis } = purges();
    const { logged, logger } = recorder();
    const results = await createRetentionSweep({
      targets: retentionTargets({
        database,
        redis,
      }),
      clock: { now: () => 'not a timestamp' },
      logger,
    }).run();
    assert({
      given: 'a clock that returns an unparsable timestamp',
      should:
        'report ok:false for the database targets with no purge issued, and sweep the Redis online set by its own clock',
      actual: {
        ok: results.map(({ operation, ok }) => [operation, ok]),
        calls,
        sweeps,
        failed: logged.filter(({ event }) => event === 'retention.sweep.failed')
          .length,
      },
      expected: {
        ok: [
          ['retention.flag_overrides', false],
          ['retention.flag_evidence', false],
          ['retention.verification', false],
          ['retention.session', false],
          ['retention.provisional_user', false],
          ['retention.outbox', false],
          ['retention.child_account_requests', true],
          ['retention.room_commands', false],
          ['retention.round_commands', false],
          ['retention.utterances', false],
          ['retention.round_check_in_attempts', false],
          ['retention.service_instances', false],
          ['retention.availability_samples', false],
          ['retention.email_delivery_event', false],
          ['retention.email_delivery', false],
          ['retention.mail_intents', false],
          ['retention.club_seat_invitations', false],
          ['retention.league_requests', false],
          ['retention.support_messages', false],
          ['retention.media_release_requests', false],
          ['retention.media_releases', false],
          ['retention.pending_ballots', false],
          ['retention.judging_stages', false],
          ['retention.round_analyses', false],
          ['retention.social_declines', false],
          ['retention.social_requests', false],
          ['retention.notifications', false],
          ['retention.notification_emails', false],
          ['retention.messaging_unread_emails', false],
          ['retention.room_invitations', false],
          ['retention.member_invitations', false],
          ['retention.watch_history', false],
          ['retention.spectator_chat', false],
          ['retention.audience_reactions', false],
          ['retention.round_floor_receipts', false],
          ['retention.round_floor_messages', false],
          ['retention.round_floor_read_states', false],
          ['retention.room_chat_receipts', false],
          ['retention.room_chat_messages', false],
          ['retention.room_chat_read_states', false],
          ['retention.challenges', false],
          ['retention.reports', false],
          ['retention.moderation', false],
          ['retention.presence_online', true],
        ],
        calls: { child_account_requests: [{ before: now, limit: 200 }] },
        sweeps: [1000],
        failed: 42,
      },
    });
  });
});
