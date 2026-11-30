import type { MessagingChannelLifecycle } from '@daisy/protocol/messaging/social';
import type { AuthorizationCapability } from '@daisy/protocol/authorization';
import type { BetaAccessState } from '@daisy/protocol/beta-access';
import type { SeatRef } from '@daisy/protocol/seats';
import type { CounterpartFact } from './authorization-lobby-facts';
/** Current producer facts only. Neither preferences nor client claims grant access. */
export type AuthorizationPrincipal =
  | { readonly kind: 'anonymous' }
  | {
      readonly kind: 'service';
      readonly serviceId: string;
      readonly scope: 'foundation';
      readonly capabilities: readonly AuthorizationCapability[];
    }
  | {
      readonly kind: 'user';
      readonly userId: string;
      readonly actorId: string | null;
    }
  /**
   * ADR 0079: the admin app's service, authenticated by a signed request.
   * Its capabilities come from server configuration for the verified key,
   * never from the request; `operatorRef` is the service's attestation of
   * which operator it already authorized.
   */
  | {
      readonly kind: 'operator_service';
      readonly serviceId: string;
      readonly keyId: string;
      readonly operatorRef: string;
      readonly capabilities: readonly AuthorizationCapability[];
    };
export type { AuthorizationCapability } from '@daisy/protocol/authorization';
export type AccountAuthorizationFact = {
  readonly userId: string;
  readonly actorId: string | null;
  readonly member: boolean;
  readonly erased: boolean;
  readonly revision: number;
  /**
   * The account's own beta access (ADR 0075), read under the same fence.
   * Null when the account has no beta row: it never claimed a username, or
   * it was erased. Only `approved` may use participant capabilities.
   */
  readonly beta: {
    readonly state: BetaAccessState;
    readonly revision: number;
  } | null;
  /**
   * The account's age band now, from its durable age record (WAIT-4.6);
   * null when it has none. Participant access needs a band at the floor.
   */
  readonly ageBand: import('@daisy/protocol/ladder').AgeBand | null;
  /** A suspension or ban is in force (ADR 0103); it withdraws participant access. */
  readonly restricted: boolean;
  /**
   * The lobbies a guardian limits this minor to. Null or absent is no
   * boundary: an adult, or a minor whose guardian limits no lobbies.
   */
  readonly boundary?: import('./authorization-lobby-facts').BoundaryFact | null;
  /** The paid entitlement to host a tournament or own a league. */
  readonly hostingPlan?: boolean;
};
export type RoomAuthorizationFact = {
  readonly kind: 'room';
  readonly roomId: string;
  readonly hostActorId: string | null;
  readonly visibility: 'public' | 'unlisted' | 'private';
  readonly status: string;
  readonly revision: number;
  readonly participants: readonly {
    readonly actorId: string;
    readonly seat: SeatRef;
  }[];
  /**
   * The Room's lobby. An event Room is decided through its fixture; any
   * other Room keeps the single-host rule, and the lobby only bounds a
   * minor. Absent is a Room whose lobby was not loaded.
   */
  readonly owner?: import('./authorization-lobby-facts').RoomOwnerFact;
};
export type RoundAuthorizationFact = {
  readonly kind: 'round';
  readonly roundId: string;
  readonly createdByActorId: string | null;
  readonly visibility: 'public' | 'unlisted' | 'private';
  readonly status: string;
  readonly participants: readonly {
    readonly actorId: string;
    readonly seat: SeatRef;
  }[];
  readonly revision: number;
  /** The Round's Room's lobby, as on the Room fact. */
  readonly owner?: import('./authorization-lobby-facts').RoomOwnerFact;
  /**
   * A Youth Round's linked adults (ADR 0155), read by the boundary; absent or
   * null on every other Round, and wherever a read never needs them.
   */
  readonly youth?: import('./live-audience').YouthLiveFact | null;
};
/** MSG owns the underlying pair/grant projection and its transactional fence. */
export type ChannelAuthorizationFact = {
  readonly kind: 'channel';
  readonly channelId: string;
  readonly policyKey: string;
  readonly policyRevision: number;
  readonly lifecycle: MessagingChannelLifecycle;
  readonly revision: number;
  readonly authority:
    | {
        readonly kind: 'dm';
        readonly lowActorId: string;
        readonly highActorId: string;
        readonly requestSenderActorId: string;
        readonly state: 'pending' | 'accepted' | 'declined' | 'cancelled';
        readonly blocked: boolean;
        readonly revision: number;
      }
    | {
        readonly kind: 'private_group';
        readonly actorId: string;
        readonly role: 'manager' | 'member' | null;
        readonly generation: number;
        readonly activeMemberActorIds: readonly string[];
      };
};
export type ContactAuthorizationFact = {
  readonly lowActorId: string;
  readonly highActorId: string;
  readonly blocked: boolean;
  readonly revision: number;
};
export type ContactPairAuthorizationFact = ContactAuthorizationFact & {
  readonly kind: 'contact_pair';
};
/** Proposed identities are an operation intent, never persisted membership. */
export type SocialCreationFact =
  | {
      readonly kind: 'social_creation';
      readonly mode: 'dm';
      readonly initiatorActorId: string;
      readonly recipientActorId: string;
      readonly policyKey: 'social.dm';
      readonly policyRevision: number;
      readonly contactPair: ContactAuthorizationFact;
    }
  | {
      readonly kind: 'social_creation';
      readonly mode: 'private_group';
      readonly initiatorActorId: string;
      readonly memberActorIds: readonly string[];
      readonly policyKey: 'social.private_group';
      readonly policyRevision: number;
      readonly contactPairs: readonly ContactAuthorizationFact[];
    };
export type SocialCreationPolicy =
  import('./social-policy').SocialContactPolicy & {
    readonly groupBlockScope?: 'all_pairs' | 'initiator';
  };
/** MSG projects the locked own file and actual channel core; no grant/age/content fields needed. */
export type PendingFileAuthorizationFact = {
  readonly kind: 'pending_file';
  readonly fileId: string;
  readonly channelId: string;
  readonly ownerActorId: string;
  readonly lifecycle:
    'reserved' | 'quarantined' | 'attached' | 'deleting' | 'deleted';
  readonly generation: number;
  readonly expectedGeneration: number;
  readonly revision: number;
  readonly channel: {
    readonly channelId: string;
    readonly kind: 'dm' | 'private_group';
    readonly policyKey: 'social.dm' | 'social.private_group';
    readonly policyRevision: number;
    readonly revision: number;
  };
};
/** MSG projects the live invitation, channel and inviter grant under its transaction fence. */
export type GroupInvitationAuthorizationFact = {
  readonly kind: 'group_invitation';
  readonly channel: {
    readonly channelId: string;
    readonly kind: 'private_group';
    readonly policyKey: 'social.private_group';
    readonly policyRevision: number;
    readonly revision: number;
    readonly lifecycle: 'active' | 'archived';
    readonly activeMemberActorIds: readonly string[];
  };
  readonly invitation: {
    readonly channelId: string;
    readonly inviterActorId: string;
    readonly inviteeActorId: string;
    readonly state: 'pending' | 'accepted' | 'declined' | 'cancelled';
    readonly generation: number;
  };
  readonly expectedGeneration?: number;
  readonly inviterGrant: {
    readonly actorId: string;
    readonly role: 'manager' | 'member' | null;
    readonly generation: number;
  };
  readonly contactPairs: readonly ContactAuthorizationFact[];
};
/** Proposed invitees are intent only; MSG owns current channel/grant/pair projections. */
export type GroupInvitationCreationAuthorizationFact = {
  readonly kind: 'group_invitation_creation';
  readonly channel: ChannelAuthorizationFact;
  readonly inviteeActorIds: readonly string[];
  readonly contactPairs: readonly ContactAuthorizationFact[];
};
/** MSG supplies a committed own receipt and fresh channel core under its transaction fence.
 * This projection grants only a minimal result; digest/original-operation binding stays with MSG.
 */
export type GroupCommandResultAuthorizationFact = {
  readonly kind: 'group_command_result';
  readonly channel: {
    readonly channelId: string;
    readonly kind: 'private_group';
    readonly policyKey: 'social.private_group';
    readonly policyRevision: number;
    readonly revision: number;
    readonly lifecycle: 'active' | 'archived';
  };
  readonly command: {
    readonly actorId: string;
    readonly requestId: string;
    readonly kind: string;
    readonly resultChannelId: string;
  };
};
/** Projected only from an existing locked MSG actor-state row, never a request intent. */
export type MessagingPreferenceAuthorizationFact = {
  readonly kind: 'channel_preference';
  readonly actorId: string;
  readonly channelId: string;
};
/** MSG projects an existing locked reaction joined to its same-channel message. */
export type MessagingReactionAuthorizationFact = {
  readonly kind: 'channel_reaction';
  readonly channel: ChannelAuthorizationFact;
  readonly reaction: {
    readonly actorId: string;
    readonly channelId: string;
    readonly messageId: string;
    readonly reaction: string;
  };
};
/** Own-association discovery only; every returned channel needs separate authorization. */
export type MessagingCollectionAuthorizationFact = {
  readonly kind: 'messaging_collection';
  readonly actorId: string;
};
/** A member's own friend list (ADR 0072), never another's. */
type FriendCollectionAuthorizationFact = {
  readonly kind: 'friend_collection';
  readonly actorId: string;
};
/** A member's own challenges (ADR 0103), never another's. */
type ChallengeCollectionAuthorizationFact = {
  readonly kind: 'challenge_collection';
  readonly actorId: string;
};
/** The people list as this member may read it (ADR 0105). */
type PeopleListAuthorizationFact = {
  readonly kind: 'people_list';
  readonly actorId: string;
};
/** A member's own moderation notices (ADR 0103). */
type ModerationNoticeAuthorizationFact = {
  readonly kind: 'moderation_notice';
  readonly actorId: string;
};
/** A member's own presence visibility setting (ADR 0072). */
type PresenceSettingAuthorizationFact = {
  readonly kind: 'presence_setting';
  readonly actorId: string;
};
/** A member's own public profile: display name, bio and photo (ADR 0143). */
type PublicProfileAuthorizationFact = {
  readonly kind: 'public_profile';
  readonly actorId: string;
};
/**
 * A member's own profile history, private Rounds included (ISSUE-600):
 * the subject is the member whose profile is read.
 */
type MemberHistoryAuthorizationFact = {
  readonly kind: 'member_history';
  readonly actorId: string;
};
export type AuthorizationInput = {
  readonly principal: AuthorizationPrincipal;
  readonly capability: AuthorizationCapability;
  readonly resource:
    | MessagingReactionAuthorizationFact
    | MessagingPreferenceAuthorizationFact
    | GroupInvitationCreationAuthorizationFact
    | GroupCommandResultAuthorizationFact
    | GroupInvitationAuthorizationFact
    | MessagingCollectionAuthorizationFact
    | FriendCollectionAuthorizationFact
    | ChallengeCollectionAuthorizationFact
    | PeopleListAuthorizationFact
    | ModerationNoticeAuthorizationFact
    | PresenceSettingAuthorizationFact
    | PublicProfileAuthorizationFact
    | MemberHistoryAuthorizationFact
    | PendingFileAuthorizationFact
    | ContactPairAuthorizationFact
    | SocialCreationFact
    | RoundAuthorizationFact
    | RoomAuthorizationFact
    | ChannelAuthorizationFact
    | import('./authorization-lobby-facts').LobbyResourceFact
    | { readonly kind: 'room_collection' }
    /** ADR 0079: the operator's account listing, and one target account (its fact is `context.account`). */
    | { readonly kind: 'account_collection' }
    | { readonly kind: 'flag_control' }
    | { readonly kind: 'account' }
    /** WATCH-7: operator moderation; each store checks its own target exists. */
    | { readonly kind: 'content_moderation' }
    /** docs/operations/business-overview.md: the aggregate-only business overview. */
    | { readonly kind: 'business_overview' }
    | { readonly kind: 'foundation' };
  readonly context: {
    readonly account: AccountAuthorizationFact | null;
    /** Named premium facts for this exact account; they do not grant participant admission or a seat. */
    readonly entitlements?: { readonly roundAnalysis: boolean };
    /** Trusted current facts/time from the same account-fenced transaction. */
    readonly now?: string;
    /** Exact fresh pair accounts under the same account fence; no age eligibility required. */
    readonly contactAccounts?: readonly AccountAuthorizationFact[];
    readonly socialAccounts?: readonly SocialAccountFact[];
    readonly socialReading?: SocialPolicyEvidence;
    readonly socialPosting?: SocialPolicyEvidence;
    readonly socialCreationPolicy?: SocialCreationPolicy;
    /** The principal's grants at the resource's lobby and its organizations. */
    readonly grants?: readonly import('./authorization-lobby-facts').GrantFact[];
    /** The role being given or removed, for `organization.roles.manage`. */
    readonly roleGiven?:
      import('./authorization-lobby-facts').RoleGivenFact | null;
    /**
     * The answer given under a capability that is both answers
     * (`channel.request.decide`, `judge.invitation.respond`). A decline is a
     * way out and no boundary stops it; left out, the answer is bounded as
     * an accept.
     */
    readonly answer?: 'accept' | 'decline';
    /** The other people the action reaches, for a minor with a boundary. */
    readonly counterparts?: readonly CounterpartFact[];
  };
};
export type { AuthorizationDecision } from './authorization-decision';

export type SocialAccountFact = {
  readonly account: AccountAuthorizationFact;
  readonly age: import('./account-age').AccountAgeFact;
  /**
   * What the DM rule reads about this account's contacts (decision 90), read
   * under the same fences; absent where no DM rule runs (reading), and then
   * no friendship, no staff link and a setting of no one.
   */
  readonly contact?: SocialContactFact;
};
export type SocialContactFact = {
  /** The scoped new-request action for this recipient and this sender. */
  readonly dmRequest?: {
    readonly initiatorActorId: string;
    readonly action: import('@daisy/protocol/dm-policy').DmRequestAction;
  };
  /** Who may send this account a new message request. */
  readonly requestSetting: import('@daisy/protocol/messaging/social').MessageRequestSetting;
  readonly protectedMessageRequests?: import('@daisy/protocol/protection-level').ProtectionLimits['messageRequests'];
  /** The other accounts in the cast it holds an accepted friendship with. */
  readonly friendActorIds: readonly string[];
  /** Its linked adults (`daisy_linked_adult_users`); empty for an adult. */
  readonly linkedAdultUserIds: readonly string[];
};
export type SocialPolicyEvidence = {
  readonly channelId: string;
  readonly policyKey: string;
  readonly policyRevision: number;
  readonly allowed: boolean;
  readonly authorityRevision: number;
  readonly relationshipRevision: number;
  readonly evaluatedAt: string;
  readonly validUntil: string;
  readonly accounts: readonly {
    readonly actorId: string;
    readonly userId: string;
    readonly accountRevision: number;
    readonly ageRevision: number | null;
  }[];
};
