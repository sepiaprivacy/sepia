ALTER TABLE "entitlements" ADD COLUMN "still_billed" jsonb;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "seats_smaller_at" bigint;--> statement-breakpoint
ALTER TABLE "seat_log" ADD COLUMN "placed_at" bigint;