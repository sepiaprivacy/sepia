ALTER TABLE "people_search_listings" ADD COLUMN "form_closed_at" bigint;--> statement-breakpoint
ALTER TABLE "people_search_listings" ADD COLUMN "form_card_at" bigint;;--> statement-breakpoint
-- What is known from before: forms that asked for a human check, those a case was refused at, and cards that handed a form over.
UPDATE "people_search_listings" l SET "form_closed_at" = x.at FROM (
	SELECT user_id, listing_id, max(at) AS at FROM (
		SELECT user_id, listing_id, at FROM "people_search_opt_outs" WHERE kind = 'opt_out' AND outcome = 'captcha_failed' AND NOT dry_run
		UNION ALL
		SELECT user_id, listing_id, coalesce(finished_at, updated_at) FROM "case_intents" WHERE kind = 'opt_out' AND outcome IN ('human_check', 'refused') AND listing_id IS NOT NULL AND NOT shadow
	) t GROUP BY user_id, listing_id
) x WHERE l.user_id = x.user_id AND l.id = x.listing_id;--> statement-breakpoint
UPDATE "people_search_listings" l SET "form_card_at" = x.at FROM (
	SELECT user_id, listing_id, max(coalesce(finished_at, updated_at)) AS at FROM "case_intents" WHERE kind = 'hand_over_removal' AND status = 'done' AND listing_id IS NOT NULL AND NOT shadow GROUP BY user_id, listing_id
) x WHERE l.user_id = x.user_id AND l.id = x.listing_id;
