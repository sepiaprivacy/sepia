CREATE TABLE "authorization_records" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"version" text NOT NULL,
	"text" text,
	"text_hash" text,
	"signed_name" text,
	"on_behalf_of" text,
	"signed_by_user_id" text,
	"relationship" text,
	"ip" text,
	"user_agent" text,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile_view_links" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"last_viewed_at" bigint,
	"stopped_at" bigint
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "authorization_revoked_at" bigint;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "notifications" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "message_id" text;--> statement-breakpoint
CREATE INDEX "authorization_records_user_at" ON "authorization_records" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "profile_view_links_user" ON "profile_view_links" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "people_search_profiles" DROP COLUMN "name_changed_at";