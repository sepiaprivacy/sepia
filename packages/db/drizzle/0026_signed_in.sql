CREATE TABLE "ask_dismissals" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"until" bigint,
	"at" bigint NOT NULL,
	CONSTRAINT "ask_dismissals_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "news_reads" (
	"user_id" text NOT NULL,
	"profile_id" text NOT NULL,
	"read_to" bigint NOT NULL,
	CONSTRAINT "news_reads_user_id_profile_id_pk" PRIMARY KEY("user_id","profile_id")
);
--> statement-breakpoint
CREATE TABLE "people_search_sightings" (
	"scan_id" text NOT NULL,
	"listing_id" text NOT NULL,
	"user_id" text NOT NULL,
	"site_id" text NOT NULL,
	"verdict" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "people_search_sightings_scan_id_listing_id_pk" PRIMARY KEY("scan_id","listing_id")
);
--> statement-breakpoint
CREATE INDEX "news_reads_profile" ON "news_reads" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "people_search_sightings_user" ON "people_search_sightings" USING btree ("user_id","scan_id");--> statement-breakpoint
-- What can still be known of earlier scans: the last one that showed a listing, and the one under way when it was first seen. Scans in between are not guessed.
INSERT INTO "people_search_sightings" ("scan_id", "listing_id", "user_id", "site_id", "verdict", "at")
SELECT s."id", l."id", l."user_id", l."site_id", l."verdict", l."last_seen_at" FROM "people_search_listings" l JOIN "people_search_scans" s ON s."id" = l."last_scan_id" AND s."user_id" = l."user_id" WHERE l."status" <> 'rejected'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "people_search_sightings" ("scan_id", "listing_id", "user_id", "site_id", "verdict", "at")
SELECT s."id", l."id", l."user_id", l."site_id", l."verdict", l."first_seen_at" FROM "people_search_listings" l JOIN "people_search_scans" s ON s."user_id" = l."user_id" AND l."first_seen_at" BETWEEN s."started_at" AND s."finished_at" WHERE l."status" <> 'rejected'
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The marker of a profile's own login moves over. Whoever manages somebody starts with their own.
INSERT INTO "news_reads" ("user_id", "profile_id", "read_to")
SELECT "user_id", "user_id", ("notifications"->>'progressSeenAt')::bigint FROM "customers" WHERE jsonb_typeof("notifications"->'progressSeenAt') = 'number'
ON CONFLICT DO NOTHING;
