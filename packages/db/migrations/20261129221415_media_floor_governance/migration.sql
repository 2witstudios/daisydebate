CREATE TABLE "media_floor_governance" (
	"singleton" boolean PRIMARY KEY,
	"governed_until" timestamp with time zone NOT NULL,
	CONSTRAINT "media_floor_governance_singleton" CHECK ("singleton" = true)
);
--> statement-breakpoint
-- The one row exists from the start, lapsed long ago, so a renewal only ever
-- updates it and no web process or test ever grows the table.
INSERT INTO "media_floor_governance" ("singleton", "governed_until") VALUES (true, to_timestamp(0)) ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- LAUNCH-7 (ADR 0943): the media worker's floor guard reads web's governance
-- to know when to close every open microphone. It writes nothing.
GRANT SELECT ON TABLE "media_floor_governance" TO daisy_media_worker;
