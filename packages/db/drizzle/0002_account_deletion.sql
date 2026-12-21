CREATE TABLE "deletion_log" (
	"id" text PRIMARY KEY NOT NULL,
	"at" bigint NOT NULL,
	"kind" text NOT NULL,
	"counts" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mailbox_tombstones" (
	"address_hash" text PRIMARY KEY NOT NULL,
	"deleted_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "mailbox_tombstones_expires" ON "mailbox_tombstones" USING btree ("expires_at");