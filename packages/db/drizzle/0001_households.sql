CREATE TABLE "household_members" (
	"profile_id" text PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"role" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"relationship" text,
	"invite_email" text,
	"invite_token_hash" text,
	"invite_expires_at" bigint,
	"invited_by" text,
	"removed_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "households" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"plan" text NOT NULL,
	"seats" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "household_members" ADD CONSTRAINT "household_members_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "household_members_household" ON "household_members" USING btree ("household_id");--> statement-breakpoint
CREATE UNIQUE INDEX "household_members_invite_token" ON "household_members" USING btree ("invite_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "household_members_one_owner" ON "household_members" USING btree ("household_id") WHERE "household_members"."role" = 'owner';--> statement-breakpoint
-- Every login owns one profile whose id is its user id: backfill a profile (customers row) for users that predate the sign-up hook.
INSERT INTO "customers" ("user_id", "created_at") SELECT "id", (extract(epoch from "created_at") * 1000)::bigint FROM "user" ON CONFLICT DO NOTHING;