CREATE TABLE "playbook_recipes" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"address" text NOT NULL,
	"provider" text NOT NULL,
	"asker" text NOT NULL,
	"body" jsonb NOT NULL,
	"body_key" text NOT NULL,
	"status" text NOT NULL,
	"ended" text,
	"proven" integer DEFAULT 1 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"why" text,
	"misfits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"learned_at" bigint NOT NULL,
	"proven_at" bigint NOT NULL,
	"last_run" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_recipes_body" ON "playbook_recipes" USING btree ("address","asker","body_key");--> statement-breakpoint
CREATE INDEX "playbook_recipes_provider" ON "playbook_recipes" USING btree ("provider","status");--> statement-breakpoint
CREATE INDEX "playbook_recipes_subject" ON "playbook_recipes" USING btree ("subject");