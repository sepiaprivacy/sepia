CREATE TABLE "complaints" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"document" text NOT NULL,
	"task_id" text,
	"snoozed_until" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"filed_at" bigint
);
--> statement-breakpoint
CREATE TABLE "sender_domains" (
	"broker_id" text NOT NULL,
	"domain" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"mails" integer DEFAULT 0 NOT NULL,
	"links" integer DEFAULT 0 NOT NULL,
	"first_seen_at" bigint NOT NULL,
	"last_seen_at" bigint NOT NULL,
	"decided_at" bigint,
	CONSTRAINT "sender_domains_broker_id_domain_pk" PRIMARY KEY("broker_id","domain")
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "reply_to" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "attachments" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "held_at" bigint;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "reply_to" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "reply_message_id" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "extended_until" bigint;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "held_at" bigint;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "email_dead" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "verify" jsonb;--> statement-breakpoint
CREATE INDEX "complaints_user" ON "complaints" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sender_domains_status" ON "sender_domains" USING btree ("status");--> statement-breakpoint
CREATE INDEX "messages_held" ON "messages" USING btree ("held_at");