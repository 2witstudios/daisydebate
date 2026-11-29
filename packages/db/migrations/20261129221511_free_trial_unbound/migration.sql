-- The free AI judge is no longer bound to the free bot Round (ADR 0941):
-- the attribution guard stops naming the binding before its columns go.
CREATE OR REPLACE FUNCTION public.guard_usage_attribution() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (NEW.id,NEW.actor_id,NEW.round_id,NEW.kind,NEW.source,NEW.reserved_at)
    IS DISTINCT FROM (OLD.id,OLD.actor_id,OLD.round_id,OLD.kind,OLD.source,OLD.reserved_at) THEN
    RAISE EXCEPTION 'usage attribution is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.state ? 'countedAt' AND (NEW.state->>'countedAt',NEW.state->>'countBasis')
    IS DISTINCT FROM (OLD.state->>'countedAt',OLD.state->>'countBasis') THEN
    RAISE EXCEPTION 'original usage count is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.state->>'kind' IN ('released','refunded') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'released or refunded use is terminal' USING ERRCODE='23514';
  END IF;
  IF OLD.state->>'kind'='definite_failure' AND NEW.state IS DISTINCT FROM OLD.state
    AND NOT (OLD.kind='ai_round' AND NEW.state->>'kind'='credited' AND NEW.state->>'providerOutcome'='definite_failure') THEN
    RAISE EXCEPTION 'unrestored failure cannot invent relief or execution' USING ERRCODE='23514';
  END IF;
  IF OLD.state->>'kind'='credited' AND
    NEW.state-'providerOutcome' IS DISTINCT FROM OLD.state-'providerOutcome' THEN
    RAISE EXCEPTION 'original platform credit is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
ALTER TABLE "usage_reservations" DROP CONSTRAINT "usage_reservations_binding_check";--> statement-breakpoint
DROP INDEX "usage_reservations_free_binding_unique";--> statement-breakpoint
ALTER TABLE "usage_reservations" DROP COLUMN "binds_free_judge";--> statement-breakpoint
ALTER TABLE "usage_reservations" DROP COLUMN "binding_released_at";