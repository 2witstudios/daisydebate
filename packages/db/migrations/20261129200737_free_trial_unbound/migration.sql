ALTER TABLE "usage_reservations" DROP CONSTRAINT "usage_reservations_binding_check";--> statement-breakpoint
DROP INDEX "usage_reservations_free_binding_unique";--> statement-breakpoint
ALTER TABLE "usage_reservations" DROP COLUMN "binds_free_judge";--> statement-breakpoint
ALTER TABLE "usage_reservations" DROP COLUMN "binding_released_at";