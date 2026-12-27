CREATE TABLE "customer_update_keys" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"update_id" text NOT NULL,
	CONSTRAINT "customer_update_keys_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "customer_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"day" text NOT NULL,
	"told" jsonb NOT NULL,
	"subject" text NOT NULL,
	"content" text NOT NULL,
	"discreet" boolean DEFAULT false NOT NULL,
	"at" bigint NOT NULL,
	"finished_at" bigint
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "time_zone" text;--> statement-breakpoint
CREATE INDEX "customer_update_keys_update" ON "customer_update_keys" USING btree ("update_id");--> statement-breakpoint
CREATE INDEX "customer_updates_user" ON "customer_updates" USING btree ("user_id","at");