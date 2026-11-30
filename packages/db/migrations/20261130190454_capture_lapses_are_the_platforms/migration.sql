-- LAUNCH-8.9a (ADR 0973): web's lease claim records every span in which no
-- capture worker held a media session, from the previous worker's last renewal
-- (renewed_at), so speech owed in it freezes as the platform's loss, never a
-- silent seat. Erased with its session.
CREATE TABLE "media_capture_lapses" (
	"session_id" text,
	"lapsed_from" timestamp with time zone,
	"lapsed_to" timestamp with time zone NOT NULL,
	CONSTRAINT "media_capture_lapses_pkey" PRIMARY KEY("session_id","lapsed_from"),
	CONSTRAINT "media_capture_lapses_span" CHECK ("lapsed_from" < "lapsed_to")
);
--> statement-breakpoint
ALTER TABLE "media_worker_leases" ADD COLUMN "renewed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- A lease live at this migration was last renewed one lease length (15 s,
-- CAPTURE_LEASE_MS) before its expiry, not at the migration's own instant.
UPDATE "media_worker_leases" SET "renewed_at" = least("renewed_at", "expires_at" - interval '15 seconds');--> statement-breakpoint
ALTER TABLE "media_capture_lapses" ADD CONSTRAINT "media_capture_lapses_session_id_media_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "media_sessions"("id") ON DELETE CASCADE;