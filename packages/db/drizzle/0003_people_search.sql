CREATE TABLE "people_search_listings" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"site_id" text NOT NULL,
	"listing_key" text NOT NULL,
	"listing_url" text NOT NULL,
	"details" text NOT NULL,
	"verdict" text NOT NULL,
	"status" text NOT NULL,
	"approved_at" bigint,
	"task_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" bigint,
	"needs" text,
	"screenshot_key" text,
	"last_scan_id" text,
	"first_seen_at" bigint NOT NULL,
	"last_seen_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people_search_opt_outs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"listing_id" text NOT NULL,
	"kind" text NOT NULL,
	"outcome" text NOT NULL,
	"dry_run" boolean NOT NULL,
	"model" text NOT NULL,
	"notes" text NOT NULL,
	"final_url" text,
	"screenshot_key" text,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people_search_profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"hints" text,
	"mode" text,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people_search_results" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"scan_id" text NOT NULL,
	"site_id" text NOT NULL,
	"outcome" text NOT NULL,
	"candidates" integer DEFAULT 0 NOT NULL,
	"notes" text NOT NULL,
	"final_url" text,
	"screenshot_key" text,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people_search_scans" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"trigger" text NOT NULL,
	"mode" text NOT NULL,
	"status" text NOT NULL,
	"sites_total" integer NOT NULL,
	"sites_searched" integer DEFAULT 0 NOT NULL,
	"started_at" bigint NOT NULL,
	"finished_at" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX "people_search_listings_key" ON "people_search_listings" USING btree ("user_id","site_id","listing_key");--> statement-breakpoint
CREATE INDEX "people_search_listings_user" ON "people_search_listings" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "people_search_opt_outs_listing" ON "people_search_opt_outs" USING btree ("user_id","listing_id","at");--> statement-breakpoint
CREATE INDEX "people_search_results_user_site" ON "people_search_results" USING btree ("user_id","site_id","at");--> statement-breakpoint
CREATE INDEX "people_search_scans_user" ON "people_search_scans" USING btree ("user_id","started_at");