CREATE TABLE "ops_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "scrubbed_at" bigint;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD COLUMN "session_id" text;