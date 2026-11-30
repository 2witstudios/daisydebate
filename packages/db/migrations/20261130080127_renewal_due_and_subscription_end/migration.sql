-- The widened period-identity CHECK is added NOT VALID: no stored row is read
-- here, and every write from now on is checked; the next folder validates it
-- (docs/operations/database.md). Every stored row already satisfies it: the
-- only non-paid, non-unpaid kind before this was renewal_failed, which the
-- old CHECK held to the same rule.
ALTER TABLE "billing_subscriptions" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_subscriptions" DROP CONSTRAINT "billing_subscriptions_period_identity_check", ADD CONSTRAINT "billing_subscriptions_period_identity_check" CHECK (coalesce(
    "evidence"->'settlement'->>'kind'='unpaid' or
    ("evidence"->'settlement'->'period'->>'subscriptionId'="id"
      and ("evidence"->'settlement'->>'kind'='paid' or
        "evidence"->'settlement'->'previous'->'period'->>'subscriptionId'="id")), false)) NOT VALID;