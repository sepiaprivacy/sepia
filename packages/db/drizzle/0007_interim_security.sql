CREATE TABLE "held_turns" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "held_turns_user_id_kind_pk" PRIMARY KEY("user_id","kind")
);
--> statement-breakpoint
CREATE TABLE "ops_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deletion_log" ADD COLUMN "profile_hash" text;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "scrubbed_at" bigint;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD COLUMN "session_id" text;