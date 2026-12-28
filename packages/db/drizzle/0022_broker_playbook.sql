CREATE TABLE "playbook_facts" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"kind" text NOT NULL,
	"slot" text,
	"value_key" text NOT NULL,
	"value" jsonb NOT NULL,
	"standing" text NOT NULL,
	"confirmed" integer DEFAULT 0 NOT NULL,
	"contradicted" integer DEFAULT 0 NOT NULL,
	"customers" integer DEFAULT 0 NOT NULL,
	"learned_from" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"catalog_at" bigint,
	"research_at" bigint,
	"page" text,
	"decided" text,
	"decided_at" bigint,
	"first_seen_at" bigint NOT NULL,
	"last_seen_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playbook_history" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "playbook_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"at" bigint NOT NULL,
	"subject" text NOT NULL,
	"fact_id" text NOT NULL,
	"kind" text NOT NULL,
	"value" jsonb,
	"what" text NOT NULL,
	"before" text,
	"after" text,
	"source" text,
	"who" text,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "playbook_outcomes" (
	"id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"channel" text NOT NULL,
	"law" text NOT NULL,
	"letter" text NOT NULL,
	"result" text NOT NULL,
	"proven" boolean DEFAULT false NOT NULL,
	"days_to_answer" integer,
	"days_to_end" integer,
	"day" bigint NOT NULL,
	"witness" text,
	"request_key" text
);
--> statement-breakpoint
CREATE TABLE "playbook_sightings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"fact_id" text NOT NULL,
	"subject" text NOT NULL,
	"supports" boolean NOT NULL,
	"source" text NOT NULL,
	"day" bigint NOT NULL,
	"witness" text,
	"proof_key" text
);
--> statement-breakpoint
ALTER TABLE "playbook_sightings" ADD CONSTRAINT "playbook_sightings_fact_id_playbook_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "public"."playbook_facts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_facts_value" ON "playbook_facts" USING btree ("subject","kind","value_key");--> statement-breakpoint
CREATE INDEX "playbook_facts_standing" ON "playbook_facts" USING btree ("standing");--> statement-breakpoint
CREATE INDEX "playbook_history_subject" ON "playbook_history" USING btree ("subject","id");--> statement-breakpoint
CREATE INDEX "playbook_history_fact" ON "playbook_history" USING btree ("fact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_outcomes_request" ON "playbook_outcomes" USING btree ("request_key");--> statement-breakpoint
CREATE INDEX "playbook_outcomes_subject" ON "playbook_outcomes" USING btree ("subject");--> statement-breakpoint
CREATE INDEX "playbook_outcomes_witness" ON "playbook_outcomes" USING btree ("witness");--> statement-breakpoint
CREATE UNIQUE INDEX "playbook_sightings_proof" ON "playbook_sightings" USING btree ("fact_id","proof_key");--> statement-breakpoint
CREATE INDEX "playbook_sightings_witness" ON "playbook_sightings" USING btree ("subject","witness");--> statement-breakpoint
-- The history is permanent, as the admin log is. One change is allowed: emptying the value and the reason of a fact that had to be erased.
CREATE FUNCTION "playbook_history_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."value" IS NULL AND NEW."reason" IS NULL
    AND (to_jsonb(NEW) - 'value' - 'reason') = (to_jsonb(OLD) - 'value' - 'reason') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'playbook_history is append-only: lines cannot be changed or deleted';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "playbook_history_no_change" BEFORE UPDATE OR DELETE ON "playbook_history" FOR EACH ROW EXECUTE FUNCTION "playbook_history_append_only"();--> statement-breakpoint
CREATE TRIGGER "playbook_history_no_truncate" BEFORE TRUNCATE ON "playbook_history" FOR EACH STATEMENT EXECUTE FUNCTION "playbook_history_append_only"();
