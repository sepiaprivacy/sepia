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
ALTER TABLE "people_search_opt_outs" ADD COLUMN "steps" integer;--> statement-breakpoint
ALTER TABLE "people_search_opt_outs" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "steps" integer;--> statement-breakpoint
ALTER TABLE "people_search_results" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "stuck_reason" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "retry_from" bigint;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "links" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "form_runs_job_key" ON "form_runs" USING btree ("user_id","job_key");