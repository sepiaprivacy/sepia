CREATE TABLE "playbook_pending" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"kind" text NOT NULL,
	"value_hash" text NOT NULL,
	"source" text NOT NULL,
	"day" bigint NOT NULL,
	"witness" text NOT NULL,
	"proof_key" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "playbook_uses" ADD COLUMN "witness" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "dead_address" text;--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_pending_proof" ON "playbook_pending" USING btree ("value_hash","proof_key");--> statement-breakpoint
CREATE INDEX "playbook_pending_subject" ON "playbook_pending" USING btree ("subject","witness");