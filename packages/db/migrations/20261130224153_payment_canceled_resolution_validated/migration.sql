-- Validates the payment state CHECK the previous folder
-- (payment_canceled_resolution) replaced NOT VALID, under a lock that leaves
-- reads and writes running. It only widens its predicate (a 'canceled'
-- resolved basis, ISSUE-1588), so no stored row should break it. A stored row
-- that did would leave the constraint NOT VALID with a warning rather than
-- block the release (docs/operations/database.md). To find such rows, take
-- the predicate from
--   select pg_get_constraintdef(oid) from pg_constraint
--   where conname = 'billing_payment_observations_state_check';
-- and select the billing_payment_observations ids where it is not true.
DO $$
BEGIN
  ALTER TABLE public.billing_payment_observations VALIDATE CONSTRAINT billing_payment_observations_state_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint billing_payment_observations_state_check on billing_payment_observations stays NOT VALID: stored rows violate it';
END $$;
