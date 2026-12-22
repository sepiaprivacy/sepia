CREATE TABLE "seat_log" (
	"owner_key" text NOT NULL,
	"person_key" text NOT NULL,
	"started_at" bigint NOT NULL,
	"ended_at" bigint,
	"worked" boolean DEFAULT true NOT NULL,
	CONSTRAINT "seat_log_owner_key_person_key_pk" PRIMARY KEY("owner_key","person_key")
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
CREATE INDEX "spend_user_at" ON "spend" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "spend_at" ON "spend" USING btree ("at");