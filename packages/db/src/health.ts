// What the operator's weekly report reads (apps/api/src/removals.ts): what failed in a window of time and why, and
// what is stuck and for how long. Counts over all customers; no names, addresses or text, only broker and site ids.

import { sql } from 'drizzle-orm'
import type { Db } from './client.ts'

export const AGE_BUCKETS = ['under 7 days', '7 to 30 days', '30 to 90 days', 'over 90 days'] as const
export type AgeBucket = (typeof AGE_BUCKETS)[number]

export interface WeeklyHealth {
  since: number
  /** Broker web forms tried in the window, by broker and outcome. */
  forms: { brokerId: string; outcome: string; n: number }[]
  /** Letters that failed to send or bounced in the window, by broker. */
  mail: { brokerId: string; kind: string; n: number }[]
  /** People-search searches in the window, by site and outcome. `audit`: a free audit, read by plain code only. */
  searches: { siteId: string; audit: boolean; outcome: string; n: number }[]
  /** Opt-outs submitted and confirmation links opened in the window (dry runs left out), by site and outcome. */
  optOuts: { siteId: string; kind: string; outcome: string; n: number }[]
  /** Requests that are not finished, by state and by how long since anything changed on them. */
  stuckRequests: { state: string; age: AgeBucket; n: number }[]
  /** People-search listings whose removal is not finished, the same way. */
  stuckListings: { status: string; age: AgeBucket; n: number }[]
  /** Events in the window that mean something did not go to plan: how many, and for how many profiles. */
  events: { kind: string; n: number; profiles: number }[]
  /** Tasks waiting for customers, by kind: the manual work the product is meant to spare them. */
  openTasks: { kind: string; n: number }[]
  /** Verified broker replies not dealt with for three days or more: never read, or filed while the agent was on hold. */
  repliesWaiting: { unread: number; filed: number }
}

/** Event kinds the report counts. Each is written where the thing happens; none is new here. */
export const TROUBLE_EVENTS = ['agent_error', 'agent_budget', 'spend_cap', 'scan_cap', 'mail_unverified', 'mail_set_aside', 'reply_unclear', 'reply_dropped', 'ps_handoff', 'letter_failed', 'letter_bounced'] as const

const DAY = 86_400_000

export interface HealthStore {
  weeklyHealth(since: number): Promise<WeeklyHealth>
}

export function createHealthStore(db: Db, now: () => number): HealthStore {
  return {
    async weeklyHealth(since) {
      const t = now()
      const age = (col: ReturnType<typeof sql>) => sql`case when ${col} > ${t - 7 * DAY} then 'under 7 days' when ${col} > ${t - 30 * DAY} then '7 to 30 days' when ${col} > ${t - 90 * DAY} then '30 to 90 days' else 'over 90 days' end`
      const kinds = sql.join(TROUBLE_EVENTS.map((k) => sql`${k}`), sql`, `)
      const [forms, mail, searches, optOuts, stuckRequests, stuckListings, events, openTasks, waiting] = await Promise.all([
        db.execute<{ broker_id: string; outcome: string; n: number }>(sql`select r.broker_id, f.outcome, count(*)::int as n from form_runs f join requests r on r.ref = f.ref and r.user_id = f.user_id where f.at >= ${since} group by 1, 2`),
        db.execute<{ broker_id: string; kind: string; n: number }>(sql`select r.broker_id, e.kind, count(*)::int as n from events e join requests r on r.ref = e.ref and r.user_id = e.user_id where e.at >= ${since} and e.kind in ('letter_failed', 'letter_bounced') group by 1, 2`),
        db.execute<{ site_id: string; audit: boolean; outcome: string; n: number }>(sql`select p.site_id, coalesce(s.trigger = 'audit', false) as audit, p.outcome, count(*)::int as n from people_search_results p left join people_search_scans s on s.id = p.scan_id where p.at >= ${since} group by 1, 2, 3`),
        db.execute<{ site_id: string; kind: string; outcome: string; n: number }>(sql`select l.site_id, o.kind, o.outcome, count(*)::int as n from people_search_opt_outs o join people_search_listings l on l.id = o.listing_id where o.at >= ${since} and not o.dry_run group by 1, 2, 3`),
        db.execute<{ state: string; age: AgeBucket; n: number }>(sql`select state, ${age(sql`updated_at`)} as age, count(*)::int as n from requests where state not in ('deleted', 'no_record', 'not_a_broker', 'bounced', 'skipped', 'opted_out') group by 1, 2`),
        db.execute<{ status: string; age: AgeBucket; n: number }>(sql`select status, ${age(sql`updated_at`)} as age, count(*)::int as n from people_search_listings where status in ('confirmed', 'reappeared', 'submitted', 'awaiting_email', 'manual', 'failed', 'id_refused') group by 1, 2`),
        db.execute<{ kind: string; n: number; profiles: number }>(sql`select kind, count(*)::int as n, count(distinct user_id)::int as profiles from events where at >= ${since} and kind in (${kinds}) group by 1`),
        db.execute<{ kind: string; n: number }>(sql`select kind, count(*)::int as n from tasks where status = 'open' group by 1`),
        db.execute<{ unread: number; filed: number }>(sql`select count(*) filter (where classified_as is null)::int as unread, count(*) filter (where classified_as is not null)::int as filed from messages where direction = 'in' and authentic and ref is not null and handled_at is null and at < ${t - 3 * DAY}`),
      ])
      return {
        since,
        forms: [...forms].map((r) => ({ brokerId: r.broker_id, outcome: r.outcome, n: r.n })),
        mail: [...mail].map((r) => ({ brokerId: r.broker_id, kind: r.kind, n: r.n })),
        searches: [...searches].map((r) => ({ siteId: r.site_id, audit: r.audit, outcome: r.outcome, n: r.n })),
        optOuts: [...optOuts].map((r) => ({ siteId: r.site_id, kind: r.kind, outcome: r.outcome, n: r.n })),
        stuckRequests: [...stuckRequests],
        stuckListings: [...stuckListings],
        events: [...events],
        openTasks: [...openTasks],
        repliesWaiting: { unread: waiting[0]?.unread ?? 0, filed: waiting[0]?.filed ?? 0 },
      }
    },
  }
}
