-- Validates the principal CHECK the previous folder (club_manager_admission)
-- replaced NOT VALID, under a lock that leaves reads and writes running. It
-- only widens the predicate (a paid club's `club:<organisation id>`), so no
-- stored row should break it. A stored row that did would leave the
-- constraint NOT VALID with a warning rather than block the release
-- (docs/operations/database.md). To find such rows:
--   select id from account_access_events
--   where principal !~ '^(signup|migration:[a-z0-9_]+|operator:[a-z0-9-]+/[a-z0-9]{24}|invitation:[a-z0-9]{24}|club:[a-z0-9]{24})$';
DO $$
BEGIN
  ALTER TABLE public.account_access_events VALIDATE CONSTRAINT account_access_events_principal_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint account_access_events_principal_check on account_access_events stays NOT VALID: stored rows violate it';
END $$;
