CREATE TABLE "playbook_approaches" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"plan" jsonb NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"used_at" bigint,
	"ended_at" bigint,
	"ended" text,
	"approved" boolean DEFAULT false NOT NULL,
	"who" text
);
--> statement-breakpoint
CREATE TABLE "playbook_studies" (
	"subject" text PRIMARY KEY NOT NULL,
	"at" bigint NOT NULL,
	"outcomes" integer NOT NULL,
	"said" text NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "playbook_uses" (
	"request_key" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"approach" text,
	"day" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "playbook_outcomes" ADD COLUMN "approach" text;--> statement-breakpoint
ALTER TABLE "playbook_outcomes" ADD COLUMN "started_day" bigint;--> statement-breakpoint
CREATE INDEX "playbook_approaches_subject" ON "playbook_approaches" USING btree ("subject");--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_approaches_active" ON "playbook_approaches" USING btree ("subject","status") WHERE "playbook_approaches"."status" in ('trial', 'in_use');--> statement-breakpoint
CREATE INDEX "playbook_uses_approach" ON "playbook_uses" USING btree ("approach");