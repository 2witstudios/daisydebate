import { listedWord } from '../lifecycle-sql';
import {
  kindsAbout,
  notificationChoicePairs,
  notificationKinds,
  notificationSubjects,
  tournamentNotificationKinds,
  type NotificationSubjectKind,
} from '@daisy/protocol/notifications';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  createdAtColumn,
  mailJobChecks,
  mailJobColumns,
  oneOf,
  timestampColumn,
  mailJobStates,
} from './columns';
import { actors } from './actors';
import { challenges } from './challenges';
import { friendships } from './friends';
import { messagingDmPairs } from './messaging-social';
import { roomInvitations } from './room-invitations';
import { memberInvitations } from './member-invitations';
import { rounds } from './rounds';
import { fixtures } from './fixtures';
import { entries } from './entries';
import { tournamentJudges } from './tournament-judges';
import { lobbies } from './lobbies';
import { actionHistory } from './grants';
import { users } from './users';
import {
  mediaReleaseClubAsks,
  mediaReleaseRequests,
  mediaReleases,
} from './media-releases';

/**
 * The stored columns that name each subject: the one place a subject meets
 * its columns, read by the subject check and by the writer (ADR 0144).
 */
export const notificationSubjectColumns = {
  round: ['round_id'],
  room_invitation: ['room_invitation_id'],
  challenge: ['challenge_id'],
  friendship: ['friendship_low_actor_id', 'friendship_high_actor_id'],
  fixture: ['fixture_id', 'notification_lobby_id', 'tab_command_id'],
  tournament_entry: ['entry_id', 'notification_lobby_id'],
  tournament_judge: ['tournament_judge_id', 'notification_lobby_id'],
  media_release_request: ['media_release_request_id'],
  media_release: ['media_release_id'],
  media_release_club_ask: ['media_release_club_ask_id'],
  dm_request: ['dm_channel_id'],
  member_invitation: ['member_invitation_id'],
} as const satisfies Record<NotificationSubjectKind, readonly string[]>;

/**
 * A row names exactly the subject its kind requires, and no other. A column
 * may serve several subjects (Tab's lobby names a fixture's, an entry's and a
 * judge invitation's), so each column is set exactly for the kinds about any
 * subject it serves.
 */
const subjectCheck = sql.raw(
  [
    ...new Set(
      notificationSubjects.flatMap(
        (subject): readonly string[] => notificationSubjectColumns[subject],
      ),
    ),
  ]
    .map((column) => {
      const kinds = notificationSubjects
        .filter((subject) =>
          (notificationSubjectColumns[subject] as readonly string[]).includes(
            column,
          ),
        )
        .flatMap(kindsAbout);
      return `("kind" in (${kinds.map((kind) => `'${kind}'`).join(', ')})) = ("${column}" is not null)`;
    })
    .join(' and '),
);

/** A media release's own notices: about the release itself, brought by nobody in particular. */
const mediaReleaseNotificationKinds = [
  'media_release_requested',
  'media_release_declined',
  'media_release_signed',
  'media_release_club_confirmed',
  'media_release_withdrawn',
] as const;

/** The kinds Watch's fan-out writes from released Round facts (WATCH-12). */
/** The Round events a watch fan-out tells everyone about once. */
export const watchFanoutKinds = [
  'followed_debater_live',
  'recording_ready',
] as const;

/**
 * A stored notification (WATCH-12, ADR 0124). There is no text, result or
 * score column, so an outcome cannot be stored in one: a row says what kind
 * of thing happened and names exactly the subject its kind requires (a
 * Round, a Room invitation, a challenge, a friendship, or a Tab fixture, entry or judge invitation), and the words come from the
 * kind when it is read. `actor_id` is who it is about: the followed
 * debater, the inviting host or the challenger. Kept 90 days after read.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<(typeof notificationKinds)[number]>().notNull(),
    roundId: text('round_id').references(() => rounds.id, {
      onDelete: 'cascade',
    }),
    roomInvitationId: text('room_invitation_id').references(
      () => roomInvitations.id,
      { onDelete: 'cascade' },
    ),
    challengeId: text('challenge_id').references(() => challenges.id, {
      onDelete: 'cascade',
    }),
    /** The friendship asked or accepted; it goes when the friendship does. */
    friendshipLowActorId: text('friendship_low_actor_id'),
    friendshipHighActorId: text('friendship_high_actor_id'),
    actorId: text('actor_id').references(() => actors.id, {
      onDelete: 'cascade',
    }),
    /** A Tab fixture, its lobby and the applied command that changed it (NTF-15). */
    fixtureId: text('fixture_id').references(() => fixtures.id, {
      onDelete: 'cascade',
    }),
    notificationLobbyId: text('notification_lobby_id').references(
      () => lobbies.id,
      { onDelete: 'cascade' },
    ),
    tabCommandId: text('tab_command_id').references(
      () => actionHistory.commandId,
      { onDelete: 'cascade' },
    ),
    /** A tournament entry its host answered, in its lobby (INTAKE-9). */
    entryId: text('entry_id'),
    /** An invitation to judge a tournament, in its lobby (INTAKE-8). */
    tournamentJudgeId: text('tournament_judge_id'),
    /** A media release request, release, or ask to a club (ADR 0151). */
    mediaReleaseRequestId: text('media_release_request_id').references(
      () => mediaReleaseRequests.id,
      { onDelete: 'cascade' },
    ),
    mediaReleaseId: text('media_release_id').references(
      () => mediaReleases.id,
      { onDelete: 'cascade' },
    ),
    mediaReleaseClubAskId: text('media_release_club_ask_id').references(
      () => mediaReleaseClubAsks.id,
      { onDelete: 'cascade' },
    ),
    /** A message request's DM channel; it goes when the DM does. */
    dmChannelId: text('dm_channel_id').references(
      () => messagingDmPairs.channelId,
      { onDelete: 'cascade' },
    ),
    /** An accepted member invitation; it goes when the invitation does. */
    memberInvitationId: text('member_invitation_id').references(
      () => memberInvitations.id,
      { onDelete: 'cascade' },
    ),
    readAt: timestampColumn('read_at'),
    createdAt: createdAtColumn(),
    /** When it last reached the member: written, or brought back unread. */
    surfacedAt: timestampColumn('surfaced_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('notifications_round_once')
      .on(table.userId, table.kind, table.roundId)
      .where(sql`${table.roundId} is not null`),
    uniqueIndex('notifications_invitation_once').on(table.roomInvitationId),
    uniqueIndex('notifications_member_invitation_once').on(
      table.memberInvitationId,
    ),
    uniqueIndex('notifications_challenge_once')
      .on(table.userId, table.kind, table.challengeId)
      .where(sql`${table.challengeId} is not null`),
    index('notifications_user_idx').on(
      table.userId,
      table.surfacedAt.desc(),
      table.id.desc(),
    ),
    index('notifications_read_idx')
      .on(table.readAt)
      .where(sql`${table.readAt} is not null`),
    index('notifications_round_idx').on(table.roundId),
    index('notifications_challenge_idx').on(table.challengeId),
    index('notifications_actor_idx').on(table.actorId),
    check('notifications_kind_check', oneOf(table.kind, notificationKinds)),
    uniqueIndex('notifications_friendship_once')
      .on(
        table.userId,
        table.kind,
        table.friendshipLowActorId,
        table.friendshipHighActorId,
      )
      .where(sql`${table.friendshipLowActorId} is not null`),
    index('notifications_friendship_idx').on(
      table.friendshipLowActorId,
      table.friendshipHighActorId,
    ),
    foreignKey({
      name: 'notifications_friendship_fk',
      columns: [table.friendshipLowActorId, table.friendshipHighActorId],
      foreignColumns: [friendships.lowActorId, friendships.highActorId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'notifications_fixture_lobby_fk',
      columns: [table.fixtureId, table.notificationLobbyId],
      foreignColumns: [fixtures.id, fixtures.lobbyId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'notifications_command_lobby_fk',
      columns: [table.tabCommandId, table.notificationLobbyId],
      foreignColumns: [actionHistory.commandId, actionHistory.lobbyId],
    }).onDelete('cascade'),
    uniqueIndex('notifications_fixture_command_once').on(
      table.userId,
      table.kind,
      table.fixtureId,
      table.tabCommandId,
    ),
    index('notifications_fixture_idx').on(
      table.fixtureId,
      table.notificationLobbyId,
    ),
    index('notifications_lobby_idx').on(table.notificationLobbyId),
    foreignKey({
      name: 'notifications_entry_lobby_fk',
      columns: [table.entryId, table.notificationLobbyId],
      foreignColumns: [entries.id, entries.lobbyId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'notifications_tournament_judge_lobby_fk',
      columns: [table.tournamentJudgeId, table.notificationLobbyId],
      foreignColumns: [tournamentJudges.id, tournamentJudges.lobbyId],
    }).onDelete('cascade'),
    // One per person per entry or invitation: a later answer or re-invite
    // brings the same row back.
    uniqueIndex('notifications_entry_once')
      .on(table.userId, table.kind, table.entryId)
      .where(sql`${table.entryId} is not null`),
    uniqueIndex('notifications_tournament_judge_once')
      .on(table.userId, table.kind, table.tournamentJudgeId)
      .where(sql`${table.tournamentJudgeId} is not null`),
    index('notifications_entry_idx').on(
      table.entryId,
      table.notificationLobbyId,
    ),
    index('notifications_tournament_judge_idx').on(
      table.tournamentJudgeId,
      table.notificationLobbyId,
    ),
    index('notifications_tab_command_idx').on(
      table.tabCommandId,
      table.notificationLobbyId,
    ),
    uniqueIndex('notifications_media_release_request_once')
      .on(table.userId, table.kind, table.mediaReleaseRequestId)
      .where(sql`${table.mediaReleaseRequestId} is not null`),
    uniqueIndex('notifications_media_release_once')
      .on(table.userId, table.kind, table.mediaReleaseId)
      .where(sql`${table.mediaReleaseId} is not null`),
    uniqueIndex('notifications_media_release_club_ask_once')
      .on(table.userId, table.kind, table.mediaReleaseClubAskId)
      .where(sql`${table.mediaReleaseClubAskId} is not null`),
    index('notifications_media_release_request_idx').on(
      table.mediaReleaseRequestId,
    ),
    index('notifications_media_release_idx').on(table.mediaReleaseId),
    index('notifications_media_release_club_ask_idx').on(
      table.mediaReleaseClubAskId,
    ),
    uniqueIndex('notifications_dm_request_once')
      .on(table.userId, table.kind, table.dmChannelId)
      .where(sql`${table.dmChannelId} is not null`),
    index('notifications_dm_channel_idx').on(table.dmChannelId),
    check('notifications_subject_check', subjectCheck),
    check(
      'notifications_actor_check',
      // These are about a Round, or a tournament fixture, entry or judge
      // invitation, alone: nobody in particular brought them (a spent trial
      // included).
      sql`(${oneOf(table.kind, ['recording_ready', 'round_started', 'premium_trial_used', ...tournamentNotificationKinds, ...mediaReleaseNotificationKinds])}) = (${table.actorId} is null)`,
    ),
  ],
);

const choicePairs = sql.raw(
  notificationChoicePairs
    .map(({ kind, channel }) => `('${kind}', '${channel}')`)
    .join(', '),
);

/** What a member has turned off, per kind and channel. A pair with no row is on. */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    channel: text('channel').notNull(),
    enabled: boolean('enabled').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.kind, table.channel] }),
    check(
      'notification_preferences_pair_check',
      sql`(${table.kind}, ${table.channel}) in (${choicePairs})`,
    ),
  ],
);

/**
 * One event of one Round has told everyone it was going to. Notifications reads
 * Broadcast and Recording as named inputs and writes nothing to them, so the
 * sweep's memory of what it has done lives here.
 */
export const notificationFanouts = pgTable(
  'notification_fanouts',
  {
    kind: text('kind').$type<(typeof watchFanoutKinds)[number]>().notNull(),
    roundId: text('round_id')
      .notNull()
      .references(() => rounds.id, { onDelete: 'cascade' }),
    createdAt: createdAtColumn(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.roundId] }),
    index('notification_fanouts_round_idx').on(table.roundId),
    check(
      'notification_fanouts_kind_check',
      oneOf(table.kind, watchFanoutKinds),
    ),
  ],
);

export const notificationEmailErrorCodes = [
  'delivery',
  'delivery-unknown',
  'suppressed',
  'recipient-gone',
  'not-owed',
  'unconfigured',
  // The member had their day's away mail (LAUNCH-11); the inbox still holds it.
  'daily-ceiling',
] as const;

/**
 * One email about one notification (LAUNCH-11, amending ADR 0144's digest):
 * owed when an emailed kind's row is written or brought back, due after its
 * kind's wait. An auditable job on the shared mail recipe: claimed under a
 * lease, retried with backoff, ending sent, failed or cancelled. It holds no
 * address or body; at send time it re-reads whether its notification is
 * unread, still stands and is still wanted by email, and is cancelled
 * `not-owed` when not. At most one is queued per notification: a row brought
 * back while one waits pushes that one back. `id` is the provider
 * idempotency key. It names its member itself and outlives its notification
 * (a declined request deletes the row), so the daily ceiling still counts
 * what was sent; a job whose notification is gone is owed nothing.
 */
export const notificationEmails = pgTable(
  'notification_emails',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    notificationId: text('notification_id').references(() => notifications.id, {
      onDelete: 'set null',
    }),
    ...mailJobColumns<typeof notificationEmailErrorCodes>(),
  },
  (table) => [
    uniqueIndex('notification_emails_one_queued')
      .on(table.notificationId)
      .where(sql`${table.state} = ${listedWord(mailJobStates, 'queued')}`),
    index('notification_emails_notification_idx').on(table.notificationId),
    index('notification_emails_user_idx').on(table.userId, table.completedAt),
    index('notification_emails_due_idx').on(table.state, table.nextAttemptAt),
    index('notification_emails_completed_idx').on(table.completedAt),
    ...mailJobChecks('notification_emails', table, notificationEmailErrorCodes),
  ],
);

/**
 * How a member is told while Daisy is open, and whether Daisy emails them
 * at all (ADR 0144). A member with no row has everything on. The inbox and
 * its badges never depend on it: these choose only how a stored notification
 * is presented, or whether any is emailed.
 */
export const notificationPresentation = pgTable('notification_presentation', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  toasts: boolean('toasts').notNull(),
  sound: boolean('sound').notNull(),
  desktopAlerts: boolean('desktop_alerts').notNull(),
  email: boolean('email').notNull(),
});
