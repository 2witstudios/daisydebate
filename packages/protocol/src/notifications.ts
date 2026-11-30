import { z } from 'zod';
import { idSchema } from './primitives';

/**
 * What a notification can be about. Each subject's owner publishes whether it
 * still stands; a stored notification names exactly the one its kind requires.
 */
export const notificationSubjects = [
  'round',
  'room_invitation',
  'challenge',
  'friendship',
  // One applied Tab command on one published fixture, in its lobby.
  'fixture',
  // A tournament entry the host answered, in its lobby (INTAKE-9).
  'tournament_entry',
  // An invitation to judge a tournament, in its lobby (INTAKE-8).
  'tournament_judge',
  // A minor's media release request, release, or ask to their club (ADR 0151).
  'media_release_request',
  'media_release',
  'media_release_club_ask',
  // A message request on a DM channel (decision 90).
  'dm_request',
  // A member invitation its person accepted (LAUNCH-13).
  'member_invitation',
] as const;
export type NotificationSubjectKind = (typeof notificationSubjects)[number];

/**
 * How long a kind's email waits after its moment (LAUNCH-11): long enough
 * that a member who comes back sees it in Daisy first. `at-once`: the moment
 * is now (a Room invitation, a tournament Room ready). `quiet`: a short wait a quick return
 * or a burst absorbs. `next-day`: a follow-up that must never land on top of
 * the email it follows (the trial offer after the analysis).
 */
export type NotificationEmailWait = 'at-once' | 'quiet' | 'next-day';

/**
 * How a kind reaches a member (ADR 0144, LAUNCH-11). An urgent kind needs the
 * member now (it may sound and raise a desktop alert while a tab is open) and
 * is never emailed: it would arrive after the moment. A durable kind can
 * wait, and is either in-app only or also emailed, one email per
 * notification, after its wait.
 */
export type NotificationKindSpec =
  | {
      readonly subject: NotificationSubjectKind;
      readonly urgency: 'urgent';
      readonly email?: never;
    }
  | {
      readonly subject: NotificationSubjectKind;
      readonly urgency: 'durable';
      readonly email: 'none' | { readonly wait: NotificationEmailWait };
    };

/**
 * The notification catalogue: one entry per kind, and the one place a kind is
 * spelled. Every list, schema, default and stored check derives from it.
 * Watch's fan-out writes the first two from released facts (WATCH-12); the
 * others are written in the transaction that produced them (ADR 0124). An
 * emailed kind names the moment that brings a member back (LAUNCH-11).
 */
const notificationCatalogue = {
  followed_debater_live: {
    subject: 'round',
    urgency: 'durable',
    email: 'none',
  },
  recording_ready: { subject: 'round', urgency: 'durable', email: 'none' },
  // The debate's clock is running: the member is needed in it now.
  round_started: { subject: 'round', urgency: 'urgent' },
  // The result, and later the member's Round analysis beside it.
  round_decision_released: {
    subject: 'round',
    urgency: 'durable',
    email: { wait: 'quiet' },
  },
  // The mail that fills seats: an away member hears at once.
  room_invitation: {
    subject: 'room_invitation',
    urgency: 'durable',
    email: { wait: 'at-once' },
  },
  // A challenge stands for two minutes: it needs the member now, or never.
  challenge_received: { subject: 'challenge', urgency: 'urgent' },
  challenge_accepted: { subject: 'challenge', urgency: 'urgent' },
  friend_request_received: {
    subject: 'friendship',
    urgency: 'durable',
    email: { wait: 'quiet' },
  },
  friend_request_accepted: {
    subject: 'friendship',
    urgency: 'durable',
    email: 'none',
  },
  friend_guardian_approval: {
    subject: 'friendship',
    urgency: 'durable',
    email: 'none',
  },
  // Someone sent a message request (decision 90); the introduction stays in
  // Messages, never in the notice.
  dm_request: {
    subject: 'dm_request',
    urgency: 'durable',
    email: { wait: 'quiet' },
  },
  // Someone joined Daisy from the member's invitation (LAUNCH-13): a social
  // moment that brings the inviter back to debate them.
  member_invitation_accepted: {
    subject: 'member_invitation',
    urgency: 'durable',
    email: { wait: 'quiet' },
  },
  // Tab (NTF-15): what one applied command on a published fixture changed for
  // the people it seats. Each waits, in-app, for the lobby's own read fences.
  judge_assigned: { subject: 'fixture', urgency: 'durable', email: 'none' },
  judge_replaced: { subject: 'fixture', urgency: 'durable', email: 'none' },
  judge_unassigned: { subject: 'fixture', urgency: 'durable', email: 'none' },
  tournament_draw_changed: {
    subject: 'fixture',
    urgency: 'durable',
    email: 'none',
  },
  // The member's tournament Round is about to start: email at once.
  tournament_room_ready: {
    subject: 'fixture',
    urgency: 'durable',
    email: { wait: 'at-once' },
  },
  tournament_results_released: {
    subject: 'fixture',
    urgency: 'durable',
    email: { wait: 'quiet' },
  },
  // Tab intake: a host answered the member's entry (never saying which
  // answer), or invited the member to judge. Both bring an away member back
  // to the tournament.
  tournament_entry_answered: {
    subject: 'tournament_entry',
    urgency: 'durable',
    email: { wait: 'quiet' },
  },
  tournament_judge_invited: {
    subject: 'tournament_judge',
    urgency: 'durable',
    email: { wait: 'quiet' },
  },
  // Media releases (ADR 0151): in-app only; a minor gets no release email.
  media_release_requested: {
    subject: 'media_release_request',
    urgency: 'durable',
    email: 'none',
  },
  media_release_declined: {
    subject: 'media_release_request',
    urgency: 'durable',
    email: 'none',
  },
  media_release_signed: {
    subject: 'media_release',
    urgency: 'durable',
    email: 'none',
  },
  media_release_club_confirmed: {
    subject: 'media_release',
    urgency: 'durable',
    email: 'none',
  },
  media_release_withdrawn: {
    subject: 'media_release',
    urgency: 'durable',
    email: 'none',
  },
  media_release_club_asked: {
    subject: 'media_release_club_ask',
    urgency: 'durable',
    email: 'none',
  },
  // The member's free trial was spent on this Round (ADR 0941 §8): its email
  // offers Premium the next day, only while that offer still stands. Never
  // owed to a member under 18 or about a Youth Round (LAUNCH-11).
  premium_trial_used: {
    subject: 'round',
    urgency: 'durable',
    email: { wait: 'next-day' },
  },
} as const satisfies Record<string, NotificationKindSpec>;

type Catalogue = typeof notificationCatalogue;
export type NotificationKind = keyof Catalogue;

/** The kinds, in catalogue order. */
export const notificationKinds = Object.keys(notificationCatalogue) as [
  NotificationKind,
  ...NotificationKind[],
];

/** The subject a kind names. */
export type SubjectOf<K extends NotificationKind> = Catalogue[K]['subject'];

export const subjectOf = <K extends NotificationKind>(kind: K): SubjectOf<K> =>
  notificationCatalogue[kind].subject;

/**
 * The subjects Tab owns: each sits behind its lobby's row security, so only
 * Tab's own read says whether a notification about one still stands.
 */
const tournamentNotificationSubjects = [
  'fixture',
  'tournament_entry',
  'tournament_judge',
] as const satisfies readonly NotificationSubjectKind[];
type TournamentNotificationSubject =
  (typeof tournamentNotificationSubjects)[number];

/** Tab's kinds: those about a tournament fixture, entry or judge (NTF-15). */
type TournamentNotificationKind = {
  [K in NotificationKind]: SubjectOf<K> extends TournamentNotificationSubject
    ? K
    : never;
}[NotificationKind];

/** Tab's kinds about one applied command on a published fixture. */
export type FixtureNotificationKind = {
  [K in NotificationKind]: SubjectOf<K> extends 'fixture' ? K : never;
}[NotificationKind];

/** The kinds that name one subject, in catalogue order. */
export const kindsAbout = (
  subject: NotificationSubjectKind,
): readonly NotificationKind[] =>
  notificationKinds.filter((kind) => subjectOf(kind) === subject);

/** A kind's entry, widened so its urgency and email can be compared. */
const specOf = (kind: NotificationKind): NotificationKindSpec =>
  notificationCatalogue[kind];

export const isUrgentNotificationKind = (kind: NotificationKind): boolean =>
  specOf(kind).urgency === 'urgent';

/** How a notification reaches a member: the inbox, or an email. */
export type NotificationChannel = 'in_app' | 'email';

/** Kinds also sent by email, one email per notification. */
export type EmailedNotificationKind = {
  [K in NotificationKind]: Catalogue[K] extends {
    readonly email: { readonly wait: NotificationEmailWait };
  }
    ? K
    : never;
}[NotificationKind];

const emailsKind = (kind: NotificationKind): kind is EmailedNotificationKind =>
  typeof specOf(kind).email === 'object';

/** Kinds sent by email, in catalogue order. */
export const emailedNotificationKinds = notificationKinds.filter(
  emailsKind,
) as [EmailedNotificationKind, ...EmailedNotificationKind[]];

export const isEmailedNotificationKind = (
  kind: string,
): kind is EmailedNotificationKind =>
  (emailedNotificationKinds as readonly string[]).includes(kind);

/** How long an emailed kind's email waits after its moment. */
export const emailWaitOf = (
  kind: EmailedNotificationKind,
): NotificationEmailWait => notificationCatalogue[kind].email.wait;

/**
 * The channels each kind is delivered on. A kind has a preference only for a
 * channel it is really sent on, so no switch controls nothing.
 */
export const notificationChannelsOf = (
  kind: NotificationKind,
): readonly NotificationChannel[] =>
  emailsKind(kind) ? ['in_app', 'email'] : ['in_app'];

/** The most notifications one read names: the rows one inbox page shows. */
const NOTIFICATIONS_READ_AT_ONCE = 50;

/**
 * Marks some of a member's own notifications read (one the member opened, or
 * those the page they are on shows), or all of them.
 */
export const notificationsReadSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    version: z.literal(1),
    kind: z.literal('some'),
    notificationIds: z.array(idSchema).min(1).max(NOTIFICATIONS_READ_AT_ONCE),
  }),
  z.strictObject({ version: z.literal(1), kind: z.literal('all') }),
]);

type InAppOnly = { readonly in_app: boolean };
type InAppAndEmail = { readonly in_app: boolean; readonly email: boolean };

/** Every channel of every kind, on or off. A missing stored choice is on. */
export type NotificationChoices = {
  readonly [K in NotificationKind]: K extends EmailedNotificationKind
    ? InAppAndEmail
    : InAppOnly;
};

const inAppOnly = z.strictObject({ in_app: z.boolean() });
const inAppAndEmail = z.strictObject({
  in_app: z.boolean(),
  email: z.boolean(),
});

const notificationChoicesSchema = z.strictObject(
  Object.fromEntries(
    notificationKinds.map((kind) => [
      kind,
      emailsKind(kind) ? inAppAndEmail : inAppOnly,
    ]),
  ),
) as unknown as z.ZodType<NotificationChoices>;

/** Version 2: per kind and channel (ADR 0124); version 1 was one in-app switch per kind. */
export const notificationPreferencesSchema = z.strictObject({
  version: z.literal(2),
  choices: notificationChoicesSchema,
});

/** Every channel on: what a member who never chose receives. */
export const defaultNotificationChoices = Object.fromEntries(
  notificationKinds.map((kind) => [
    kind,
    emailsKind(kind) ? { in_app: true, email: true } : { in_app: true },
  ]),
) as unknown as NotificationChoices;

/** The (kind, channel) pairs a member can choose, in display order. */
export const notificationChoicePairs: readonly {
  readonly kind: NotificationKind;
  readonly channel: NotificationChannel;
}[] = notificationKinds.flatMap((kind) =>
  notificationChannelsOf(kind).map((channel) => ({ kind, channel })),
);

/**
 * How a member is told while Daisy is open, and whether Daisy emails them at
 * all (ADR 0144): toasts, a sound and a desktop alert for urgent kinds, and
 * the one switch that stops every notification email whatever each kind's
 * own email choice says. None of these changes what the inbox stores.
 */
export const notificationPresentationSchema = z.strictObject({
  version: z.literal(1),
  toasts: z.boolean(),
  sound: z.boolean(),
  desktopAlerts: z.boolean(),
  email: z.boolean(),
});
export type NotificationPresentation = Omit<
  z.infer<typeof notificationPresentationSchema>,
  'version'
>;

/** What a member who never chose is given: everything on. */
export const defaultNotificationPresentation: NotificationPresentation = {
  toasts: true,
  sound: true,
  desktopAlerts: true,
  email: true,
};

/** The newest unread notifications the shell reads, for its toasts. */
export const NOTIFICATIONS_SHELL_RECENT = 10;

/**
 * What the app shell reads after its inbox rings (ADR 0144): the member's
 * unread count for the badge, their newest unread notifications in the words
 * the inbox uses (for toasts and alerts), and how they chose to be told. A
 * toast is a view of a stored row; this never carries anything the inbox
 * does not.
 */
export const notificationShellSchema = z.strictObject({
  version: z.literal(1),
  unread: z.int().nonnegative(),
  recent: z
    .array(
      z.strictObject({
        id: idSchema,
        kind: z.enum(notificationKinds),
        text: z.string().min(1).max(300),
        href: z.string().startsWith('/').max(300),
        surfacedAt: z.iso.datetime(),
      }),
    )
    .max(NOTIFICATIONS_SHELL_RECENT),
  presentation: notificationPresentationSchema.omit({ version: true }),
});
export type NotificationShell = z.infer<typeof notificationShellSchema>;

/**
 * Whether a kind is Tab's: about a tournament fixture, entry or judge
 * invitation, so only Tab's own lobby-scoped read says whether it stands.
 */
export const isTournamentNotificationKind = (
  kind: NotificationKind,
): kind is TournamentNotificationKind =>
  (tournamentNotificationSubjects as readonly string[]).includes(
    subjectOf(kind),
  );

/** Tab's kinds, in catalogue order. */
export const tournamentNotificationKinds = notificationKinds.filter(
  isTournamentNotificationKind,
);

/** The account owed one notification and the actor it is about. */
export type NotificationRecipient = {
  readonly userId: string;
  readonly about: string | null;
};
