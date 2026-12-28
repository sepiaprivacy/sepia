CREATE TABLE "unknown_sites" (
	"domain" text PRIMARY KEY NOT NULL,
	"seen" integer DEFAULT 1 NOT NULL,
	"first_seen_at" bigint NOT NULL,
	"last_seen_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "case_intents" ADD COLUMN "query" jsonb;--> statement-breakpoint
ALTER TABLE "people_search_scans" ADD COLUMN "round" jsonb;