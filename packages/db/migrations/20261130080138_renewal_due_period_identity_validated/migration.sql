-- Validates the widened period-identity CHECK the previous folder added NOT
-- VALID, under a lock that leaves reads and writes running. A stored row that
-- broke it would leave it NOT VALID with a warning rather than block the
-- release (docs/operations/database.md); this query finds such rows:
--   select id from billing_subscriptions where not coalesce(
--     evidence->'settlement'->>'kind'='unpaid' or
--     (evidence->'settlement'->'period'->>'subscriptionId'=id
--       and (evidence->'settlement'->>'kind'='paid' or
--         evidence->'settlement'->'previous'->'period'->>'subscriptionId'=id)), false);
DO $$
BEGIN
  ALTER TABLE public.billing_subscriptions
    VALIDATE CONSTRAINT billing_subscriptions_period_identity_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint billing_subscriptions_period_identity_check on billing_subscriptions stays NOT VALID: stored rows violate it';
END $$;
