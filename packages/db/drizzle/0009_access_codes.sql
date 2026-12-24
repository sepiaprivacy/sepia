CREATE TABLE "access_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"label" text,
	"plan" text NOT NULL,
	"days" integer NOT NULL,
	"max_uses" integer NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"redeem_until" bigint NOT NULL,
	"disabled_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "access_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"code_id" text NOT NULL,
	"user_id" text,
	"person_key" text NOT NULL,
	"plan" text NOT NULL,
	"starts_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"revoked_at" bigint,
	"ended_at" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX "access_codes_hash" ON "access_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "access_grants_code_person" ON "access_grants" USING btree ("code_id","person_key");--> statement-breakpoint
CREATE UNIQUE INDEX "access_grants_code_user" ON "access_grants" USING btree ("code_id","user_id");--> statement-breakpoint
CREATE INDEX "access_grants_user" ON "access_grants" USING btree ("user_id");