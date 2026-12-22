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
CREATE TABLE "people_search_names" (
	"account_id" text NOT NULL,
	"name_key" text NOT NULL,
	"first_at" bigint NOT NULL,
	"last_at" bigint NOT NULL,
	CONSTRAINT "people_search_names_account_id_name_key_pk" PRIMARY KEY("account_id","name_key")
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
CREATE TABLE "seat_log" (
	"owner_key" text NOT NULL,
	"person_key" text NOT NULL,
	"started_at" bigint NOT NULL,
	"ended_at" bigint,
	"worked" boolean DEFAULT true NOT NULL,
	CONSTRAINT "seat_log_owner_key_person_key_pk" PRIMARY KEY("owner_key","person_key")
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
CREATE TABLE "spend" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"model" text NOT NULL,
	"micro_usd" bigint NOT NULL,
	"estimated" boolean DEFAULT false NOT NULL,
	"ref" text,
	"target" text,
	"outcome" text,
	"steps" integer DEFAULT 0 NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "authorization_revoked_at" bigint;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "notifications" jsonb;--> statement-breakpoint
ALTER TABLE "deletion_log" ADD COLUMN "profile_hash" text;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "kind" text DEFAULT 'form' NOT NULL;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "start_url" text;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "confirmation" text;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "filled" jsonb;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "submit_pressed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "missing" jsonb;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "prompt_tokens" integer;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "completion_tokens" integer;--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "job_key" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "reply_to" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "attachments" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "held_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "submitted_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "confirm_mail_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "record_known" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "removed_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "scrubbed_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_opt_outs" ADD COLUMN "steps" integer;--> statement-breakpoint
ALTER TABLE "people_search_opt_outs" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "queries" text;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "steps" integer;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "people_search_scans" ADD COLUMN "cost_micros" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "reply_to" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "reply_message_id" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "extended_until" bigint;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "held_at" bigint;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "email_dead" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "verify" jsonb;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "stuck_reason" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "retry_from" bigint;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "links" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "message_id" text;--> statement-breakpoint
CREATE INDEX "authorization_records_user_at" ON "authorization_records" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "complaints_user" ON "complaints" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "profile_view_links_user" ON "profile_view_links" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sender_domains_status" ON "sender_domains" USING btree ("status");--> statement-breakpoint
CREATE INDEX "spend_user_at" ON "spend" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "spend_at" ON "spend" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "form_runs_job_key" ON "form_runs" USING btree ("user_id","job_key");--> statement-breakpoint
CREATE INDEX "messages_held" ON "messages" USING btree ("held_at");