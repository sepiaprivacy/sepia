ALTER TABLE "spend" ADD COLUMN "payer_key" text;--> statement-breakpoint
CREATE INDEX "spend_payer_at" ON "spend" USING btree ("payer_key","at");