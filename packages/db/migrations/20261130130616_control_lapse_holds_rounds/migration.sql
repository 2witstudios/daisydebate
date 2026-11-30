-- LAUNCH-8.1: a renewal that finds governance already run out records the
-- lapse it ends, so a Round that ran through it is held from its start.
ALTER TABLE "media_floor_governance" ADD COLUMN "lapsed_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "media_floor_governance" ADD COLUMN "lapsed_to" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "media_floor_governance" ADD CONSTRAINT "media_floor_governance_lapse" CHECK (("lapsed_from" is null) = ("lapsed_to" is null) and ("lapsed_from" is null or "lapsed_from" < "lapsed_to"));--> statement-breakpoint
-- A lapse of web's governance is a platform incident of its own cause.
ALTER TABLE "round_incidents" DROP CONSTRAINT "round_incidents_cause_check", ADD CONSTRAINT "round_incidents_cause_check" CHECK ("cause" in ('vendor_unreachable', 'room_retired', 'control_unreachable'));