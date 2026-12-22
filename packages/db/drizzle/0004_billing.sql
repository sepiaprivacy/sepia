CREATE TABLE "billing_events" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"type" text NOT NULL,
	"at" bigint NOT NULL,
	"received_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "entitlements" (
	"user_id" text PRIMARY KEY NOT NULL,
	"plan" text NOT NULL,
	"period" text,
	"status" text NOT NULL,
	"source" text,
	"product_id" text,
	"pending_product_id" text,
	"expires_at" bigint,
	"grace_expires_at" bigint,
	"will_renew" boolean DEFAULT false NOT NULL,
	"management_url" text,
	"sandbox" boolean DEFAULT false NOT NULL,
	"last_event_at" bigint,
	"refreshed_at" bigint,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "billing_events_user" ON "billing_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "entitlements_expires" ON "entitlements" USING btree ("expires_at");