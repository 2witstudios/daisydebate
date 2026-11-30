-- Validates the five CHECKs the previous folder (tab_intake) replaced NOT
-- VALID, under a lock that leaves reads and writes running. Each only widens
-- its predicate (a new entry status, two new notification kinds and their
-- subjects), so no stored row should break one. A stored row that did would
-- leave that constraint NOT VALID with a warning rather than block the release
-- (docs/operations/database.md). To find such rows, take the constraint's
-- predicate from
--   select conrelid::regclass, conname, pg_get_constraintdef(oid)
--   from pg_constraint where conname in ('entries_status_check',
--     'notification_preferences_pair_check', 'notifications_kind_check',
--     'notifications_subject_check', 'notifications_actor_check');
-- and select the rows of its table where that predicate is not true, e.g.
--   select id from entries
--   where status not in ('pending', 'accepted', 'declined', 'withdrawn');
DO $$
BEGIN
  ALTER TABLE public.entries VALIDATE CONSTRAINT entries_status_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint entries_status_check on entries stays NOT VALID: stored rows violate it';
END $$;
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE public.notification_preferences VALIDATE CONSTRAINT notification_preferences_pair_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint notification_preferences_pair_check on notification_preferences stays NOT VALID: stored rows violate it';
END $$;
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE public.notifications VALIDATE CONSTRAINT notifications_kind_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint notifications_kind_check on notifications stays NOT VALID: stored rows violate it';
END $$;
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE public.notifications VALIDATE CONSTRAINT notifications_subject_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint notifications_subject_check on notifications stays NOT VALID: stored rows violate it';
END $$;
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE public.notifications VALIDATE CONSTRAINT notifications_actor_check;
EXCEPTION WHEN check_violation THEN
  RAISE WARNING 'constraint notifications_actor_check on notifications stays NOT VALID: stored rows violate it';
END $$;
