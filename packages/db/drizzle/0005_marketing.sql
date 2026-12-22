CREATE TABLE "marketing_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"segment" text,
	"content_hash" text NOT NULL,
	"created_at" bigint NOT NULL,
	"last_sent_at" bigint
);
--> statement-breakpoint
CREATE TABLE "marketing_consents" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"opted_in" boolean NOT NULL,
	"source" text NOT NULL,
	"wording_version" text,
	"wording" text,
	"ip" text,
	"user_agent" text,
	"note" text,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_sends" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"message_id" text,
	"error" text,
	"at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_suppressions" (
	"user_id" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "marketing_consents_user_at" ON "marketing_consents" USING btree ("user_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_sends_campaign_user" ON "marketing_sends" USING btree ("campaign_id","user_id");--> statement-breakpoint
CREATE INDEX "marketing_sends_user_at" ON "marketing_sends" USING btree ("user_id","at");--> statement-breakpoint
-- Consent records are proof: append-only. Rows are inserted, and deleted only with the account; never changed.
CREATE FUNCTION "marketing_consents_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'marketing_consents is append-only: add a new record instead of changing one';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "marketing_consents_no_update" BEFORE UPDATE ON "marketing_consents" FOR EACH ROW EXECUTE FUNCTION "marketing_consents_append_only"();