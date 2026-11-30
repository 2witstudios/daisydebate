-- LAUNCH-8.1 (ADR 0968): the renewal that finds web's floor governance run
-- out records the lapse it ends, every one, so a Round that ran through any of
-- them is held from its start.
CREATE TABLE "media_floor_lapses" (
	"lapsed_from" timestamp with time zone PRIMARY KEY,
	"lapsed_to" timestamp with time zone NOT NULL,
	CONSTRAINT "media_floor_lapses_span" CHECK ("lapsed_from" < "lapsed_to")
);
--> statement-breakpoint
-- A lapse of web's governance is a platform incident of its own cause.
ALTER TABLE "round_incidents" DROP CONSTRAINT "round_incidents_cause_check", ADD CONSTRAINT "round_incidents_cause_check" CHECK ("cause" in ('vendor_unreachable', 'room_retired', 'control_unreachable'));