ALTER TABLE "billing_subscriptions" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_subscriptions" DROP CONSTRAINT "billing_subscriptions_period_identity_check", ADD CONSTRAINT "billing_subscriptions_period_identity_check" CHECK (coalesce(
    "evidence"->'settlement'->>'kind'='unpaid' or
    ("evidence"->'settlement'->'period'->>'subscriptionId'="id"
      and ("evidence"->'settlement'->>'kind'='paid' or
        "evidence"->'settlement'->'previous'->'period'->>'subscriptionId'="id")), false));