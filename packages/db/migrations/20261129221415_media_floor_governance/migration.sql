CREATE TABLE "media_floor_governance" (
	"singleton" boolean PRIMARY KEY,
	"governed_until" timestamp with time zone NOT NULL,
	CONSTRAINT "media_floor_governance_singleton" CHECK ("singleton" = true)
);
--> statement-breakpoint
-- LAUNCH-7 (ADR 0943): the media worker's floor guard reads web's governance
-- to know when to close every open microphone. It writes nothing.
GRANT SELECT ON TABLE "media_floor_governance" TO daisy_media_worker;
