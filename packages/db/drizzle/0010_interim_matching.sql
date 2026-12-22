CREATE TABLE "dependent_attestations" (
	"profile_id" text PRIMARY KEY NOT NULL,
	"by_user_id" text NOT NULL,
	"relationship" text NOT NULL,
	"version" text NOT NULL,
	"text" text NOT NULL,
	"ip" text,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people_search_names" (
	"account_id" text NOT NULL,
	"name_key" text NOT NULL,
	"first_at" bigint NOT NULL,
	"last_at" bigint NOT NULL,
	CONSTRAINT "people_search_names_account_id_name_key_pk" PRIMARY KEY("account_id","name_key")
);
--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "submitted_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "confirm_mail_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "record_known" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "removed_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_profiles" ADD COLUMN "name_changed_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "queries" text;--> statement-breakpoint
ALTER TABLE "people_search_scans" ADD COLUMN "cost_micros" integer DEFAULT 0 NOT NULL;