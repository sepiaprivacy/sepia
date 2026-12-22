CREATE TABLE "waitlist" (
	"id" text PRIMARY KEY NOT NULL,
	"email_hash" text NOT NULL,
	"email" text NOT NULL,
	"plan" text,
	"source" text,
	"created_at" bigint NOT NULL,
	"notified_at" bigint,
	"invited_at" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_email_hash" ON "waitlist" USING btree ("email_hash");--> statement-breakpoint
CREATE INDEX "waitlist_created" ON "waitlist" USING btree ("created_at");