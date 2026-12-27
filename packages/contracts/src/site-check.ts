// The site check (docs/admin.md "Site checks"): one look at a people-search site's own public page, by plain code. POST /check on
// the browser service. The request has no field for a name or anything else of a person, and neither side accepts one.

import { z } from 'zod'

export const SITE_CHECK_RESULTS = ['works', 'unreadable', 'human_check', 'turned_away', 'our_error'] as const
/** `works`: it opens and the search form can be read. `our_error`: our side failed, which says nothing about the site. */
export type SiteCheckResult = (typeof SITE_CHECK_RESULTS)[number]

/**
 * Why. `unreadable`: `no_form` (it opens, code finds no search form), `page_gone` (404), `server_error`, `not_reached` (no
 * answer, no such address), `moved` (it leads to another site) or `timeout`. `human_check`: `check_page`. `turned_away`:
 * `refused`. The rest are on our side.
 */
export const SITE_CHECK_REASONS = ['no_form', 'page_gone', 'server_error', 'not_reached', 'moved', 'timeout', 'check_page', 'refused', 'bad_address', 'browser_error', 'network', 'abandoned', 'service_down'] as const
export type SiteCheckReason = (typeof SITE_CHECK_REASONS)[number]

export const SiteVisitRequest = z.strictObject({
  /** The plain address of a public page: no query, no fragment, no placeholder. */
  url: z.string().url().max(300).refine((u) => /^https?:/.test(u) && !/[?#{}@]|%7b/i.test(u), 'must be the plain address of a public page'),
  /** The site's own domains: the only ones the browser may be on. */
  domains: z.array(z.string().min(3)).min(1).max(10),
  timeoutSeconds: z.number().int().min(30).max(300),
})
export type SiteVisitRequest = z.infer<typeof SiteVisitRequest>

export const SiteVisit = z.object({
  result: z.enum(SITE_CHECK_RESULTS),
  reason: z.enum(SITE_CHECK_REASONS).nullable(),
  /** HTTP status, when the browser says. */
  status: z.number().int().nullable(),
  /** PNG, base64. */
  screenshot: z.string().max(20_000_000).nullable(),
  seconds: z.number(),
})
export type SiteVisit = z.infer<typeof SiteVisit>
