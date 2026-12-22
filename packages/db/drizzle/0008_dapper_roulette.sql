CREATE TABLE "held_turns" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "held_turns_user_id_kind_pk" PRIMARY KEY("user_id","kind")
);
--> statement-breakpoint
ALTER TABLE "deletion_log" ADD COLUMN "profile_hash" text;