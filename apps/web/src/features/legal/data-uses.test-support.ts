import { FLOOR_OUTAGE_BOUND_MS } from '@daisy/protocol/floor-guard';
import { premiumOfferPrice } from '../billing/premium-price';
import { CHALLENGE_TTL_MS } from '../challenges/operations';
import { dec251ContactsPolicy } from '../contacts/request-policy';
import { INVITATION_DAYS } from '../parental-controls/guardian-invitation';
import { MEMBER_INVITATION_TTL_MS } from '@daisy/protocol/member-invitation';
import { OFFICIALS_RECORDING_RETENTION_MS } from '../recording/audience';
import { REPORT_EVIDENCE_RETENTION_MS } from '../reports/operations';
import {
  casualAiJudgeCostText,
  freeTrialText,
} from '../pricing/free-trial-text';
import { privacyDocument, termsDocument } from './documents';
import {
  awayMailCeilingWords,
  emailedMomentWords,
  unreadMessagesWords,
} from '../notifications/email/notice';

/**
 * The legal register (LAUNCH-6.1): every data use the product has, and where
 * the served text tells a member about it. Its rows are the record of
 * processing (docs/operations/compliance.md: each Data classes row and each
 * Processors row, by its exact name) and every store the one retention sweep
 * prunes (by target name). data-uses.test.ts fails when a row or target has
 * no entry here, when a section stops saying its words, or when a stated
 * period differs from the window the sweep actually applies.
 */

type ServedDocument = 'privacy' | 'terms';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const countWords = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];

/** Words a served section must contain. */
type Disclosure = {
  readonly document: ServedDocument;
  readonly section: string;
  readonly words: readonly string[];
};

/** A use the served text discloses, or one it need not, and why. */
export type DataUse =
  | { readonly kind: 'disclosed'; readonly disclosures: readonly Disclosure[] }
  | { readonly kind: 'not-disclosed'; readonly reason: string };

/** How a sweep target's period reaches the served text. */
type RetentionUse =
  /** The words name the target's own window, as `periodPhrases` spells it. */
  | { readonly kind: 'stated'; readonly disclosure: Disclosure }
  /**
   * The target deletes at each row's own expiry; `windowMs` is the owning
   * code's named value for it, which the words must spell.
   */
  | {
      readonly kind: 'own-expiry';
      readonly windowMs: number;
      readonly disclosure: Disclosure;
    }
  /** Nothing a member can see or would recognise; why. */
  | { readonly kind: 'internal'; readonly reason: string };

const said = (section: string, ...words: readonly string[]): Disclosure => ({
  document: 'privacy',
  section,
  words,
});
const termsSay = (
  section: string,
  ...words: readonly string[]
): Disclosure => ({ document: 'terms', section, words });

const disclosed = (...disclosures: readonly Disclosure[]): DataUse => ({
  kind: 'disclosed',
  disclosures,
});
const notDisclosed = (reason: string): DataUse => ({
  kind: 'not-disclosed',
  reason,
});

/** compliance.md, "Data classes": one entry per row, by its exact name. */
export const dataClassUses: Readonly<Record<string, DataUse>> = {
  'Sign-in': disclosed(
    said(
      'what-we-keep',
      'email address',
      'sign-in methods',
      'passkeys',
      'network address',
    ),
    said(
      'how-long',
      'Sign-in links and expired sessions are deleted within 24 hours',
    ),
  ),
  'Round media continuity': disclosed(
    said('watching', 'microphone and camera choices for a round'),
  ),
  'Processing consent': disclosed(
    said(
      'analytics',
      'consent cookie lasts 180 days',
      'account consent is stored until account erasure',
    ),
  ),
  'Unlisted Round link': disclosed(
    said('watching', 'unlisted link sets one cookie'),
  ),
  'Competitive record': disclosed(
    said('what-we-keep', 'results, ballots and written reasons', 'ratings'),
    said('how-long', 'stay on the public record'),
  ),
  'Ranked content': disclosed(
    said('rounds', 'Ranked rounds are always public'),
    said(
      'how-long',
      'Ranked video and transcripts are kept for as long as Daisy runs ranked seasons',
    ),
    termsSay('your-content', 'ranked content waiver'),
  ),
  'Casual recordings': disclosed(
    said('rounds', 'only when its host chose that'),
    said(
      'how-long',
      'A casual recording is kept until any participant',
      'shown to its judges, moderators and host for 14 days after the round ends',
    ),
  ),
  'Agreement signatures': disclosed(
    said('how-long', 'signed ranked content waiver'),
  ),
  'Age and Terms': disclosed(
    said(
      'what-we-keep',
      'month and year you were born',
      'terms version you accepted',
    ),
  ),
  'Room creation draft': notDisclosed(
    'The new-Room form’s last answer, held at most five minutes so a preview keeps its settings, and deleted before an account closes: part of using the form, never kept.',
  ),
  'Private profile': disclosed(
    said('what-we-keep', 'optional onboarding questions'),
  ),
  'Public profile': disclosed(
    said('what-we-keep', 'display name, a bio and a photo'),
    said('who-sees-it', 'display name, bio and photo'),
  ),
  'Social graph': disclosed(
    said(
      'what-we-keep',
      'friends, follows, blocks, challenges and invitations',
    ),
  ),
  Messages: disclosed(
    said(
      'messages',
      'message request',
      'group conversations',
      'direct and group messages are kept until you delete them or close your account',
    ),
  ),
  'Message request setting': disclosed(
    said('messages', 'everyone, friends only or no one'),
  ),
  'Round speech': disclosed(
    said('rounds', 'turned into a transcript'),
    said(
      'ai',
      'audio is held in memory only until it is transcribed',
      'Round analyses are deleted 180 days after they are made',
    ),
  ),
  'Member documents and folders': disclosed(
    said('what-we-keep', 'prep library'),
    said('how-long', 'Prep material'),
  ),
  'Assistant conversations': notDisclosed(
    'The Assistant answers no one until its release flag opens (ADR 0979). The privacy notice names these conversations, and what goes to the model provider, before it does: a notice change for the owner (ASST-26).',
  ),
  'Document draft recovery': disclosed(
    said('watching', 'unsaved prep edits for up to seven days'),
  ),
  'Ballot draft': disclosed(said('watching', 'unsaved ballot')),
  'Access and entitlements': disclosed(
    said('what-we-keep', 'which plan'),
    said('who-sees-it', 'whether you hold Premium now'),
  ),
  'League requests': disclosed(
    said('how-long', 'a request to talk about running a league'),
  ),
  'Support messages': disclosed(
    said('what-we-keep', 'If you write to support'),
    said('how-long', 'A support message'),
  ),
  'Media release requests': disclosed(
    said(
      'how-long',
      'A request to a parent to sign a media release',
      'unless it produced a release that is still active',
      'an address that asked us to stop is remembered, as a one-way hash, until it asks again',
    ),
  ),
  'Media releases': disclosed(
    said('young-members', 'three years after it is withdrawn'),
  ),
  'Email delivery': disclosed(
    said(
      'how-long',
      'Email delivery records',
      'a one-way hash of an address that bounced or complained, which we keep so we never mail it again',
    ),
  ),
  Moderation: disclosed(said('how-long', 'A report is kept while it is open')),
  'Content moderation records': disclosed(
    said('what-we-keep', 'any report you file or that names you'),
  ),
  'Spectator chat': disclosed(
    said('messages', 'Audience chat is public', 'audience chat and reactions'),
  ),
  'Round floor chat': disclosed(
    said('messages', 'floor chat 180 days after its round ended'),
  ),
  'Room chat': disclosed(said('messages', 'Room chat is deleted 180 days')),
  'Published audience state': disclosed(
    said('who-sees-it', 'Tigris stores video, audience state'),
  ),
  'Audience reactions': disclosed(said('messages', 'reactions 180 days')),
  Following: disclosed(said('what-we-keep', 'follows')),
  'Watch history': disclosed(
    said('how-long', 'watch history is kept for one year'),
  ),
  Notifications: disclosed(
    said('how-long', 'A notification is deleted 90 days after you read it'),
    // Every emailed moment and the daily ceiling, from the catalogue and the
    // one ceiling value (LAUNCH-11).
    said(
      'your-rights',
      ...Object.values(emailedMomentWords),
      unreadMessagesWords,
      awayMailCeilingWords,
      'A member under 18 is never emailed an offer',
    ),
  ),
  'Room invitations': disclosed(
    said('how-long', 'room or club seat invitation'),
  ),
  'Member invitations': disclosed(
    said(
      'what-we-keep',
      'If you invite someone: the email address you enter',
      'for a link only a one-way hash of it',
      'If someone invited you by email and you have no account',
    ),
    said('how-long', 'an accepted invitation keeps who invited whom'),
    said('young-members', 'Daisy sends no invitation email for them'),
  ),
  'Organization membership and authority': disclosed(
    said('what-we-keep', 'clubs, schools and leagues you belong to'),
  ),
  'Tournament record': disclosed(said('what-we-keep', 'tournament entries')),
  'Guardian relationship': disclosed(
    said('young-members', 'record of who agreed to the link'),
  ),
  'Protection levels': disclosed(
    said(
      'young-members',
      'set limits on friends, message requests and ranked play',
    ),
  ),
  'Viewer counts': disclosed(said('watching', 'Necessary viewer counting')),
  'Operational logs': disclosed(
    said('errors', 'operational logs', 'no longer than 30 days'),
  ),
  'Operator data': notDisclosed(
    'The operators’ own accounts in the separate admin app; it holds no member’s data.',
  ),
  Newsletter: disclosed(
    said('why', 'newsletter'),
    said('your-rights', 'unsubscribe from the newsletter'),
    said('who-sees-it', 'beehiiv runs the newsletter'),
  ),
};

/** compliance.md, "Processors": one entry per row, by its exact name. */
export const processorUses: Readonly<Record<string, DataUse>> = {
  'Fly.io': disclosed(said('who-sees-it', 'Fly.io hosts the service')),
  Tailscale: notDisclosed(
    'The operators’ private network; member traffic and data never pass through it.',
  ),
  Tigris: disclosed(said('who-sees-it', 'Tigris stores video')),
  'Brave Search API': notDisclosed(
    'No search key is set, so no query goes anywhere (ADR 0979). Setting one is a notice change for the owner (ASST-26).',
  ),
  'Profile photo check (vendor not chosen)': notDisclosed(
    'No vendor is chosen, so no photo goes anywhere; an operator checks each one (PROF-12). Naming one is a notice change.',
  ),
  Resend: disclosed(said('who-sees-it', 'Resend sends email')),
  'OpenRouter and the transcription provider': disclosed(
    said('who-sees-it', 'OpenRouter and our transcription provider'),
  ),
  beehiiv: disclosed(said('who-sees-it', 'beehiiv')),
  Sentry: disclosed(
    said('who-sees-it', 'Sentry receives error reports'),
    said('errors', 'Sentry'),
  ),
  PostHog: disclosed(said('analytics', 'PostHog in the United States')),
  Stripe: disclosed(
    said('who-sees-it', 'Stripe takes payments'),
    said('payments', 'Stripe collects your card and billing details'),
  ),
};

const internal = (reason: string): RetentionUse => ({
  kind: 'internal',
  reason,
});
const stated = (section: string, words: string): RetentionUse => ({
  kind: 'stated',
  disclosure: said(section, words),
});

/**
 * How the served text may spell a window of `days`: the test reads each
 * target's window from the sweep and requires its words to contain one of
 * these, so a changed window fails until the served sentence changes too.
 */
export const periodPhrases = (windowMs: number): readonly string[] => {
  const days = windowMs / DAY_MS;
  const minutes = windowMs / MINUTE_MS;
  if (Number.isInteger(days))
    return days === 1
      ? ['24 hours']
      : days === 365
        ? ['365 days', 'one year']
        : days === 1095
          ? ['three years']
          : [`${days} days`];
  if (Number.isInteger(minutes) && minutes < 60)
    return [`${countWords[minutes] ?? minutes} minutes`, `${minutes} minutes`];
  return [`${windowMs} ms`];
};

/** A period some code owns as a named value, and the words that state it. */
type BoundPeriod = {
  readonly windowMs: number;
  readonly disclosure: Disclosure;
};

/**
 * Periods the served text states that no sweep target measures: each is the
 * owning code's named value, so the test binds the words to it.
 */
export const boundPeriods: Readonly<Record<string, BoundPeriod>> = {
  'A member invitation’s life (DEC-559)': {
    windowMs: MEMBER_INVITATION_TTL_MS,
    disclosure: said(
      'how-long',
      'An invitation stops working 14 days after it is sent',
    ),
  },
  'The officials’ casual recording (TAB-6.15)': {
    windowMs: OFFICIALS_RECORDING_RETENTION_MS,
    disclosure: said(
      'how-long',
      'shown to its judges, moderators and host for 14 days after the round ends',
    ),
  },
};
const ownExpiry = (
  windowMs: number,
  section: string,
  words: string,
): RetentionUse => ({
  kind: 'own-expiry',
  windowMs,
  disclosure: said(section, words),
});

const ledger =
  'A short-lived command or delivery ledger that names no member beyond what the record already keeps.';
const emailJobs = stated(
  'how-long',
  'Email delivery records, and the emails we queue for you, go after 30 days',
);

/** Every target the one retention sweep prunes (retention-net.test.ts). */
export const retentionUses: Readonly<Record<string, RetentionUse>> = {
  'retention.audience_reactions': stated(
    'messages',
    'audience chat and reactions 180 days after they were posted',
  ),
  'retention.availability_samples': internal(
    'Service health samples; no member data.',
  ),
  'retention.challenges': ownExpiry(
    CHALLENGE_TTL_MS,
    'how-long',
    'A challenge goes once its two minutes are up',
  ),
  'retention.child_account_requests': ownExpiry(
    INVITATION_DAYS * DAY_MS,
    'young-members',
    'can be claimed for 14 days, and then its contact details are cleared',
  ),
  'retention.club_seat_invitations': stated(
    'how-long',
    'a room or club seat invitation 30 days after it ends',
  ),
  'retention.email_delivery': emailJobs,
  'retention.email_delivery_event': emailJobs,
  'retention.flag_evidence': internal(
    'Release-control audit of operator changes (compliance, FLAGS); it names operators, not members.',
  ),
  'retention.flag_overrides': internal(
    'Ended per-account release overrides: which features an operator opened early for an account, deleted a day after they end.',
  ),
  'retention.judging_stages': stated(
    'ai',
    'the AI judge’s working notes and Round analyses are deleted 180 days after they are made',
  ),
  'retention.league_requests': stated(
    'how-long',
    'a request to talk about running a league, are deleted 365 days after they were sent',
  ),
  'retention.mail_intents': emailJobs,
  'retention.media_release_requests': stated(
    'how-long',
    'A request to a parent to sign a media release is deleted 30 days after it ends',
  ),
  'retention.media_releases': stated(
    'young-members',
    'for three years after it is withdrawn',
  ),
  'retention.messaging_unread_emails': emailJobs,
  'retention.moderation': stated(
    'how-long',
    'for 365 days after the account is closed',
  ),
  'retention.notification_emails': emailJobs,
  'retention.notifications': stated(
    'how-long',
    'A notification is deleted 90 days after you read it',
  ),
  'retention.outbox': internal(ledger),
  'retention.pending_ballots': stated(
    'ai',
    'AI ballots still waiting for a result, the AI judge’s working notes and Round analyses are deleted 180 days after they are made',
  ),
  'retention.presence_online': internal(
    'Who is online right now, an expiring Redis set.',
  ),
  'retention.provisional_user': stated(
    'how-long',
    'An unfinished sign-up is deleted after 24 hours',
  ),
  'retention.reports': ownExpiry(
    REPORT_EVIDENCE_RETENTION_MS,
    'how-long',
    'A report is kept while it is open and for 365 days after it closes',
  ),
  'retention.room_chat_messages': stated(
    'messages',
    'Room chat is deleted 180 days after the room started or closed',
  ),
  'retention.room_chat_read_states': stated(
    'messages',
    'Room chat is deleted 180 days',
  ),
  'retention.room_chat_receipts': stated(
    'messages',
    'Room chat is deleted 180 days',
  ),
  'retention.room_commands': internal(ledger),
  'retention.member_invitations': stated(
    'how-long',
    'is deleted 30 days after that unless it was accepted',
  ),
  'retention.room_invitations': stated(
    'how-long',
    'a room or club seat invitation 30 days after it ends',
  ),
  'retention.round_analyses': stated(
    'ai',
    'Round analyses are deleted 180 days after they are made',
  ),
  'retention.round_check_in_attempts': internal(ledger),
  'retention.round_commands': internal(ledger),
  'retention.round_floor_messages': stated(
    'messages',
    'floor chat 180 days after its round ended',
  ),
  'retention.round_floor_read_states': stated(
    'messages',
    'floor chat 180 days after its round ended',
  ),
  'retention.round_floor_receipts': stated(
    'messages',
    'floor chat 180 days after its round ended',
  ),
  'retention.service_instances': internal(
    'Which web machines are running; no member data.',
  ),
  'retention.session': stated(
    'how-long',
    'expired sessions are deleted within 24 hours',
  ),
  'retention.social_declines': ownExpiry(
    dec251ContactsPolicy.requests.declineBlockMs,
    'how-long',
    'they cannot send you another request for 30 days',
  ),
  'retention.social_requests': internal(
    'The 24-hour count of requests an account sent, kept to rate-limit them.',
  ),
  'retention.spectator_chat': stated(
    'messages',
    'audience chat and reactions 180 days after they were posted',
  ),
  'retention.support_messages': stated(
    'how-long',
    'A support message, and a request to talk about running a league, are deleted 365 days after they were sent',
  ),
  'retention.utterances': stated(
    'how-long',
    'Transcripts of casual rounds are deleted after 180 days',
  ),
  'retention.verification': stated(
    'how-long',
    'Sign-in links and expired sessions are deleted within 24 hours',
  ),
  'retention.watch_history': stated(
    'how-long',
    'watch history is kept for one year after your last visit',
  ),
};

const trial = freeTrialText();

/**
 * What the product does that is not a data class, read from the code that
 * owns it, so a change there fails until the served text follows: the
 * mission's named uses (LAUNCH-6.2, LAUNCH-6.3).
 */
export const productFacts: Readonly<Record<string, readonly Disclosure[]>> = {
  'Premium at the price on sale (ADR 0941)': [
    termsSay('premium', premiumOfferPrice, 'every month until you cancel'),
  ],
  'The free trial (ADR 0941)': [
    termsSay('premium', ...(trial === null ? [] : [trial])),
    termsSay('ai-judging', casualAiJudgeCostText()),
  ],
  'The web-outage cut-off (ADR 0943)': [
    said(
      'rounds',
      `switched off within ${Math.ceil(FLOOR_OUTAGE_BOUND_MS / 1000)} seconds`,
    ),
    termsSay(
      'limits',
      `switched off within ${Math.ceil(FLOOR_OUTAGE_BOUND_MS / 1000)} seconds`,
    ),
  ],
  "The owner's aggregate counts (ADR 0969)": [
    said('why', 'count, in aggregate, how Daisy is used', 'name nobody'),
  ],
  'AI judging and analysis are automated': [
    said('ai', 'automated and can be wrong'),
    termsSay('ai-judging', 'automated and can be wrong'),
  ],
  'Error reports and sampled traces, no URL query (LAUNCH-3)': [
    said(
      'errors',
      'one in a hundred requests',
      'query part of any web address',
    ),
  ],
  'Members aged 13 to 17': [
    said('young-members', 'Youth lobby', 'media release'),
    said(
      'messages',
      'An adult cannot send a message request to a member under 18',
    ),
    termsSay('your-content', 'Youth ranked content waiver'),
  ],
  'The under-13 refusal cookie': [
    said(
      'young-members',
      'a cookie for 24 hours that records only that sign-up was refused',
    ),
  ],
  'A judge is never broadcast (ISSUE-1494)': [
    said(
      'rounds',
      'A judge’s camera and voice are never broadcast or recorded',
    ),
    termsSay(
      'your-content',
      'A judge’s camera and voice are never broadcast or recorded',
    ),
  ],
};

/** The served documents the register names, by key. */
export const servedDocuments = {
  privacy: privacyDocument,
  terms: termsDocument,
} as const;
