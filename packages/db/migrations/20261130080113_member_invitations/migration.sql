CREATE TABLE "member_invitations" (
	"id" text PRIMARY KEY,
	"inviter_user_id" text NOT NULL,
	"channel" text NOT NULL,
	"email" text,
	"link_digest" text,
	"room_id" text,
	"seat" text,
	"state" text NOT NULL,
	"accepted_user_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_invitations_channel_check" CHECK ("channel" in ('email', 'link')),
	CONSTRAINT "member_invitations_state_check" CHECK ("state" in ('pending', 'accepted', 'withdrawn', 'superseded')),
	CONSTRAINT "member_invitations_seat_check" CHECK ("seat" is null or "seat" in ('side', 'speaker', 'judge')),
	CONSTRAINT "member_invitations_room_seat_check" CHECK (("room_id" is null) = ("seat" is null)),
	CONSTRAINT "member_invitations_email_normalized" CHECK ("email" is null or ("email" = lower(btrim("email")) and length("email") between 3 and 320)),
	CONSTRAINT "member_invitations_email_check" CHECK (("channel" = 'email' and ("email" is not null or "state" = 'accepted')) or ("channel" = 'link' and "email" is null)),
	CONSTRAINT "member_invitations_link_check" CHECK (("channel" = 'link' and ("link_digest" is not null) = ("state" = 'pending')) or ("channel" = 'email' and "link_digest" is null)),
	CONSTRAINT "member_invitations_accepted_check" CHECK (("state" = 'accepted') = ("accepted_user_id" is not null)),
	CONSTRAINT "member_invitations_ended_check" CHECK (("state" = 'pending') = ("ended_at" is null)),
	CONSTRAINT "member_invitations_not_self" CHECK ("accepted_user_id" is null or "accepted_user_id" <> "inviter_user_id"),
	CONSTRAINT "member_invitations_expiry_check" CHECK (isfinite("expires_at") and "expires_at" > "created_at")
);
--> statement-breakpoint
ALTER TABLE "mail_intents" ADD COLUMN "member_invitation_id" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "member_invitation_id" text;--> statement-breakpoint
CREATE INDEX "mail_intents_member_invitation_idx" ON "mail_intents" ("member_invitation_id");--> statement-breakpoint
CREATE INDEX "member_invitations_inviter_idx" ON "member_invitations" ("inviter_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "member_invitations_email_idx" ON "member_invitations" ("email") WHERE "email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "member_invitations_link_digest_unique" ON "member_invitations" ("link_digest") WHERE "link_digest" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "member_invitations_accepted_once" ON "member_invitations" ("accepted_user_id") WHERE "accepted_user_id" is not null;--> statement-breakpoint
CREATE INDEX "member_invitations_room_idx" ON "member_invitations" ("room_id");--> statement-breakpoint
CREATE INDEX "member_invitations_created_idx" ON "member_invitations" ("created_at");--> statement-breakpoint
CREATE INDEX "member_invitations_expires_idx" ON "member_invitations" ("expires_at") WHERE "state" <> 'accepted';--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_member_invitation_once" ON "notifications" ("member_invitation_id");--> statement-breakpoint
ALTER TABLE "mail_intents" ADD CONSTRAINT "mail_intents_member_invitation_id_member_invitations_id_fkey" FOREIGN KEY ("member_invitation_id") REFERENCES "member_invitations"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "member_invitations" ADD CONSTRAINT "member_invitations_inviter_user_id_users_id_fkey" FOREIGN KEY ("inviter_user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_invitations" ADD CONSTRAINT "member_invitations_room_id_rooms_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_invitations" ADD CONSTRAINT "member_invitations_accepted_user_id_users_id_fkey" FOREIGN KEY ("accepted_user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_member_invitation_id_member_invitations_id_fkey" FOREIGN KEY ("member_invitation_id") REFERENCES "member_invitations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mail_intents" ADD CONSTRAINT "mail_intents_member_invitation_check" CHECK (("purpose" = 'member-invitation' and ("member_invitation_id" is not null or "state" in ('sent', 'failed', 'cancelled'))) or ("purpose" <> 'member-invitation' and "member_invitation_id" is null));--> statement-breakpoint
ALTER TABLE "account_access_events" DROP CONSTRAINT "account_access_events_principal_check", ADD CONSTRAINT "account_access_events_principal_check" CHECK ("principal" ~ '^(signup|migration:[a-z0-9_]+|operator:[a-z0-9-]+/[a-z0-9]{24}|invitation:[a-z0-9]{24})$');--> statement-breakpoint
ALTER TABLE "mail_intents" DROP CONSTRAINT "mail_intents_purpose_check", ADD CONSTRAINT "mail_intents_purpose_check" CHECK ("purpose" in ('beta-invitation', 'beta-approved', 'beta-requests-digest', 'club-seat-invitation', 'member-invitation'));--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_pair_check", ADD CONSTRAINT "notification_preferences_pair_check" CHECK (("kind", "channel") in (('followed_debater_live', 'in_app'), ('recording_ready', 'in_app'), ('round_started', 'in_app'), ('round_decision_released', 'in_app'), ('round_decision_released', 'email'), ('room_invitation', 'in_app'), ('room_invitation', 'email'), ('challenge_received', 'in_app'), ('challenge_accepted', 'in_app'), ('friend_request_received', 'in_app'), ('friend_request_received', 'email'), ('friend_request_accepted', 'in_app'), ('friend_guardian_approval', 'in_app'), ('dm_request', 'in_app'), ('dm_request', 'email'), ('member_invitation_accepted', 'in_app'), ('member_invitation_accepted', 'email'), ('judge_assigned', 'in_app'), ('judge_replaced', 'in_app'), ('judge_unassigned', 'in_app'), ('tournament_draw_changed', 'in_app'), ('tournament_room_ready', 'in_app'), ('tournament_room_ready', 'email'), ('tournament_results_released', 'in_app'), ('tournament_results_released', 'email'), ('media_release_requested', 'in_app'), ('media_release_declined', 'in_app'), ('media_release_signed', 'in_app'), ('media_release_club_confirmed', 'in_app'), ('media_release_withdrawn', 'in_app'), ('media_release_club_asked', 'in_app'), ('premium_trial_used', 'in_app'), ('premium_trial_used', 'email')));--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check", ADD CONSTRAINT "notifications_kind_check" CHECK ("kind" in ('followed_debater_live', 'recording_ready', 'round_started', 'round_decision_released', 'room_invitation', 'challenge_received', 'challenge_accepted', 'friend_request_received', 'friend_request_accepted', 'friend_guardian_approval', 'dm_request', 'member_invitation_accepted', 'judge_assigned', 'judge_replaced', 'judge_unassigned', 'tournament_draw_changed', 'tournament_room_ready', 'tournament_results_released', 'media_release_requested', 'media_release_declined', 'media_release_signed', 'media_release_club_confirmed', 'media_release_withdrawn', 'media_release_club_asked', 'premium_trial_used'));--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check", ADD CONSTRAINT "notifications_subject_check" CHECK (("kind" in ('followed_debater_live', 'recording_ready', 'round_started', 'round_decision_released', 'premium_trial_used')) = ("round_id" is not null) and ("kind" in ('room_invitation')) = ("room_invitation_id" is not null) and ("kind" in ('challenge_received', 'challenge_accepted')) = ("challenge_id" is not null) and ("kind" in ('friend_request_received', 'friend_request_accepted', 'friend_guardian_approval')) = ("friendship_low_actor_id" is not null) and ("kind" in ('friend_request_received', 'friend_request_accepted', 'friend_guardian_approval')) = ("friendship_high_actor_id" is not null) and ("kind" in ('judge_assigned', 'judge_replaced', 'judge_unassigned', 'tournament_draw_changed', 'tournament_room_ready', 'tournament_results_released')) = ("fixture_id" is not null) and ("kind" in ('judge_assigned', 'judge_replaced', 'judge_unassigned', 'tournament_draw_changed', 'tournament_room_ready', 'tournament_results_released')) = ("notification_lobby_id" is not null) and ("kind" in ('judge_assigned', 'judge_replaced', 'judge_unassigned', 'tournament_draw_changed', 'tournament_room_ready', 'tournament_results_released')) = ("tab_command_id" is not null) and ("kind" in ('media_release_requested', 'media_release_declined')) = ("media_release_request_id" is not null) and ("kind" in ('media_release_signed', 'media_release_club_confirmed', 'media_release_withdrawn')) = ("media_release_id" is not null) and ("kind" in ('media_release_club_asked')) = ("media_release_club_ask_id" is not null) and ("kind" in ('dm_request')) = ("dm_channel_id" is not null) and ("kind" in ('member_invitation_accepted')) = ("member_invitation_id" is not null));