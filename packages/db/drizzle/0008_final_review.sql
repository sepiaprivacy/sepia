ALTER TABLE "customers" ADD COLUMN "stopped_by_person_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "pick_checked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" DROP COLUMN "phone";
