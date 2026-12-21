CREATE TABLE "broker_stats" (
	"broker_id" text PRIMARY KEY NOT NULL,
	"form_submitted" integer DEFAULT 0 NOT NULL,
	"form_failed" integer DEFAULT 0 NOT NULL,
	"captcha_failed" integer DEFAULT 0 NOT NULL,
	"replies_deleted" integer DEFAULT 0 NOT NULL,
	"replies_refused" integer DEFAULT 0 NOT NULL,
	"best_model" text,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"user_id" text PRIMARY KEY NOT NULL,
	"legal_name" text,
	"jurisdiction" text,
	"city" text,
	"region" text,
	"country" text,
	"phone" text,
	"known_emails" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mailbox" text,
	"status" text DEFAULT 'onboarding' NOT NULL,
	"authorization" jsonb,
	"first_letters_approved_at" bigint,
	"last_agent_run_at" bigint,
	"next_agent_run_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"ref" text,
	"actor" text NOT NULL,
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"data" jsonb,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"ref" text NOT NULL,
	"outcome" text NOT NULL,
	"model" text NOT NULL,
	"steps" integer NOT NULL,
	"seconds" integer NOT NULL,
	"final_url" text,
	"screenshot_key" text,
	"notes" text NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"ref" text,
	"direction" text NOT NULL,
	"message_id" text NOT NULL,
	"in_reply_to" text,
	"from_addr" text NOT NULL,
	"to_addr" text NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"spf" text,
	"dkim" text,
	"authentic" boolean,
	"auth_reason" text,
	"classified_as" text,
	"quote" text,
	"raw_key" text,
	"handled_at" bigint,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_tokens" (
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"platform" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "push_tokens_user_id_token_pk" PRIMARY KEY("user_id","token")
);
--> statement-breakpoint
CREATE TABLE "requests" (
	"ref" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"broker_id" text NOT NULL,
	"jurisdiction" text NOT NULL,
	"channel" text NOT NULL,
	"state" text NOT NULL,
	"escalation" integer DEFAULT 0 NOT NULL,
	"refusals" integer DEFAULT 0 NOT NULL,
	"answered" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deletion_chased" boolean DEFAULT false NOT NULL,
	"sent_at" bigint,
	"due_at" bigint,
	"closed_at" bigint,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"ref" text,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"answer" text,
	"created_at" bigint NOT NULL,
	"resolved_at" bigint
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_mailbox" ON "customers" USING btree ("mailbox");--> statement-breakpoint
CREATE INDEX "events_user_at" ON "events" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "form_runs_ref" ON "form_runs" USING btree ("ref");--> statement-breakpoint
CREATE INDEX "messages_user" ON "messages" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "messages_ref" ON "messages" USING btree ("ref");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_message_id" ON "messages" USING btree ("user_id","message_id");--> statement-breakpoint
CREATE INDEX "requests_user" ON "requests" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "requests_user_broker" ON "requests" USING btree ("user_id","broker_id");--> statement-breakpoint
CREATE INDEX "requests_due" ON "requests" USING btree ("due_at");--> statement-breakpoint
CREATE INDEX "tasks_user_status" ON "tasks" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "account_user" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_user" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier" ON "verification" USING btree ("identifier");