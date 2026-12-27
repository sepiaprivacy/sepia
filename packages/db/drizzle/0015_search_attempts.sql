CREATE TABLE "people_search_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"user_id" text NOT NULL,
	"scan_id" text NOT NULL,
	"site_id" text NOT NULL,
	"listing_id" text,
	"outcome" text NOT NULL,
	"reason" text,
	"details" text NOT NULL,
	"page" text,
	"screenshot_key" text,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "people_search_attempts_user_site" ON "people_search_attempts" USING btree ("user_id","site_id","seq");