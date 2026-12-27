ALTER TABLE "access_codes" ADD COLUMN "people" integer;--> statement-breakpoint
ALTER TABLE "access_grants" ADD COLUMN "people" integer;--> statement-breakpoint
ALTER TABLE "entitlements" ADD COLUMN "people" integer;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "seats_before" integer;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "seats_before_at" bigint;