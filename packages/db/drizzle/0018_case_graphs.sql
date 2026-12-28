CREATE TABLE "case_fact_links" (
	"fact_id" text NOT NULL,
	"listing_id" text NOT NULL,
	"relation" text NOT NULL,
	"user_id" text NOT NULL,
	"effect" text,
	"attempt_id" text,
	"page_hash" text,
	"quote" text,
	"at" bigint NOT NULL,
	CONSTRAINT "case_fact_links_fact_id_listing_id_relation_pk" PRIMARY KEY("fact_id","listing_id","relation")
);
--> statement-breakpoint
CREATE TABLE "case_facts" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" bigserial NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"role" text,
	"standing" text NOT NULL,
	"value_key" text NOT NULL,
	"value" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "case_intents" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"shadow" boolean DEFAULT false NOT NULL,
	"parent_id" text,
	"kind" text,
	"is_goal" boolean DEFAULT false NOT NULL,
	"site_id" text,
	"listing_id" text,
	"name_id" text,
	"city_id" text,
	"direction_key" text,
	"repeat_key" text NOT NULL,
	"repeats" integer DEFAULT 0 NOT NULL,
	"chosen_by" text NOT NULL,
	"reason" text NOT NULL,
	"why" text,
	"status" text NOT NULL,
	"rank" integer DEFAULT 0 NOT NULL,
	"needs_model" boolean DEFAULT false NOT NULL,
	"visits_site" boolean DEFAULT false NOT NULL,
	"acts" boolean DEFAULT false NOT NULL,
	"max_attempts" integer NOT NULL,
	"max_micro_usd" bigint,
	"max_seconds" integer NOT NULL,
	"run_after" bigint NOT NULL,
	"deadline_at" bigint,
	"attempts" integer DEFAULT 0 NOT NULL,
	"put_back" integer DEFAULT 0 NOT NULL,
	"claim_token" text,
	"worker" text,
	"claimed_at" bigint,
	"lease_until" bigint,
	"stop_why" text,
	"outcome" text,
	"detail" text,
	"evidence_kind" text,
	"evidence_id" text,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"finished_at" bigint
);
--> statement-breakpoint
CREATE TABLE "case_submissions" (
	"key" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"intent_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"kind" text NOT NULL,
	"site_id" text NOT NULL,
	"listing_id" text,
	"target_key" text NOT NULL,
	"state" text NOT NULL,
	"begun_at" bigint NOT NULL,
	"settled_at" bigint,
	"evidence_kind" text,
	"evidence_id" text
);
--> statement-breakpoint
ALTER TABLE "form_runs" ADD COLUMN "proof" text;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "judge_again_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_opt_outs" ADD COLUMN "proof" text;--> statement-breakpoint
ALTER TABLE "case_fact_links" ADD CONSTRAINT "case_fact_links_fact_id_case_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "public"."case_facts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_intents" ADD CONSTRAINT "case_intents_parent_id_case_intents_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."case_intents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_submissions" ADD CONSTRAINT "case_submissions_intent_id_case_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."case_intents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_fact_links_listing" ON "case_fact_links" USING btree ("user_id","listing_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_facts_value" ON "case_facts" USING btree ("user_id","kind","value_key");--> statement-breakpoint
CREATE INDEX "case_intents_user" ON "case_intents" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "case_intents_queue" ON "case_intents" USING btree ("status","run_after");--> statement-breakpoint
CREATE UNIQUE INDEX "case_intents_repeat" ON "case_intents" USING btree ("user_id","shadow","repeat_key") WHERE "case_intents"."status" in ('open', 'queued', 'running', 'dropped');--> statement-breakpoint
CREATE UNIQUE INDEX "case_intents_site_visit" ON "case_intents" USING btree ("site_id") WHERE "case_intents"."status" = 'running' and "case_intents"."visits_site";--> statement-breakpoint
CREATE UNIQUE INDEX "case_submissions_attempt" ON "case_submissions" USING btree ("intent_id","attempt");--> statement-breakpoint
CREATE UNIQUE INDEX "case_submissions_unsettled" ON "case_submissions" USING btree ("user_id","kind","target_key") WHERE "case_submissions"."state" in ('begun', 'unclear');--> statement-breakpoint
CREATE INDEX "case_submissions_user" ON "case_submissions" USING btree ("user_id","begun_at");