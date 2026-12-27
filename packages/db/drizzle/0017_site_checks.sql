CREATE TABLE "site_checks" (
	"site_id" text PRIMARY KEY NOT NULL,
	"at" bigint NOT NULL,
	"result" text NOT NULL,
	"reason" text,
	"site_result" text,
	"site_reason" text,
	"site_at" bigint,
	"last_good_at" bigint,
	"last_change_at" bigint,
	"failed_in_a_row" integer DEFAULT 0 NOT NULL,
	"failing_since" bigint,
	"stopped_at" bigint,
	"back_at" bigint,
	"screenshot_key" text
);
