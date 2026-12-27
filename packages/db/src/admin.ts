// What the admin panel reads (apps/api/src/admin*.ts, docs/admin.md), and its permanent log. Counts, times, ids and fixed
// words over all customers. Nothing here opens an encrypted column of a customer; `loginEmail` is the one thing that returns
// something personal, and its caller writes the log. Not part of `AppStore`: only the admin routes make one.
//
// The store reviewers' demo account is left out everywhere: its people, sites and letters are made up.

import { and, asc, desc, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm'
import { user } from './auth-schema.ts'
import type { AccessGrantRecord } from './access-codes.ts'
import { planFrom, type EntitlementRecord } from './billing.ts'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import type { HouseholdRecord, MemberRecord } from './households.ts'
import { accessGrants, adminLog, customers, entitlements, householdMembers, households } from './schema.ts'
import type { SpendKind } from './spend.ts'

const DAY = 86_400_000

/** Not the demo account: the ids apps/api/src/review-ids.ts makes. */
const real = (col: SQL) => sql`not starts_with(${col}, 'review_') and not starts_with(${col}, 'prf_de30de30de30de30')`

/** Outcomes that say nothing about a site: it was not searched, or our own browser was down. */
const NOT_TRIED = sql`('not_searchable', 'postponed', 'unavailable')`
/** Reasons that mean our side stopped the try, not the site. */
const OURS = sql`('unreachable', 'browser_error', 'model_error', 'no_model_key', 'abandoned', 'private_address', 'bad_url', 'cost_limit', 'timeout_before_start', 'lost', 'invalid_result')`
const WORKED = sql`('found', 'none', 'submitted')`
/** A reason is a short fixed word. Anything else is not shown, whatever wrote it. */
const word = (col: SQL) => sql`case when ${col} ~ '^[a-z][a-z_]{0,59}$' then ${col} end`

/**
 * Every try on a people-search site or a broker's web form, in one shape. `site` is `ps:<site id>` or `broker:<broker id>`.
 * A failed search of a free audit is a page of its own: an audit reads by plain code only, and what that cannot read says nothing
 * about the site (as in `deadEnds`). A form run without a model is one whose result our own side lost, whatever it says.
 */
const TRIES = sql`(
  select p.id, p.at, p.user_id, 'ps:' || p.site_id as site, case when p.outcome not in ${WORKED} and s.trigger = 'audit' then 'audit' else 'search' end as page, p.outcome, ${word(sql`p.reason`)} as reason
    from people_search_results p left join people_search_scans s on s.id = p.scan_id where p.outcome not in ${NOT_TRIED}
  union all
  select o.id, o.at, o.user_id, 'ps:' || l.site_id, case when o.kind = 'verify' then 'confirm' else 'opt_out' end, o.outcome, case when o.model = '' then 'lost' end
    from people_search_opt_outs o join people_search_listings l on l.id = o.listing_id and l.user_id = o.user_id
    where not o.dry_run and o.outcome not in ${NOT_TRIED}
  union all
  select f.id, f.at, f.user_id, 'broker:' || r.broker_id, case when f.kind = 'confirm' then 'confirm' else 'form' end, f.outcome, case when f.model = '' then 'lost' else ${word(sql`f.reason`)} end
    from form_runs f join requests r on r.ref = f.ref and r.user_id = f.user_id where f.outcome not in ${NOT_TRIED}
)`

export type TriedPage = 'search' | 'audit' | 'opt_out' | 'confirm' | 'form'

export interface PageTries {
  site: string
  page: TriedPage
  lastSuccessAt: number | null
  lastFailureAt: number | null
  /** The first failure after the last success. null: the newest try worked. */
  failingSince: number | null
  /** The first success after the last failure. null: the newest try failed. */
  workingSince: number | null
  days30: { tries: number; worked: number }
  /** Outcomes of the newest tries of the last 14 days, newest first, ten at most. */
  latest: string[]
}

export interface AdminCustomerRow {
  number: number
  userId: string
  login: boolean
  status: 'onboarding' | 'active' | 'paused' | 'deleting'
  createdAt: number
  stopped: boolean
  lastRunAt: number | null
  nextRunAt: number | null
}

export interface TroubleRow {
  id: string
  at: number
  kind: string
  site: string | null
  customer: number | null
  outcome: string | null
  reason: string | null
}

export interface TroubleFilter {
  kinds: readonly string[]
  since: number
  until?: number
  sites?: readonly string[]
  customer?: number
  before?: { at: number; id: string }
  limit: number
}

export interface AdminLogFilter {
  actions?: readonly string[]
  sites?: readonly string[]
  customer?: number
  since?: number
  until?: number
  /** Older than this line. */
  before?: number
  limit: number
}

export interface AdminLogEntry {
  who: string
  action: string
  customerNumber?: number | null
  site?: string | null
  reason?: string | null
  outcome: string
}

export interface AdminStore {
  addAdminLog(e: AdminLogEntry): Promise<void>
  /** Newest first. */
  listAdminLog(f: AdminLogFilter): Promise<{ id: number; at: number; who: string; action: string; customer: number | null; site: string | null; reason: string | null; outcome: string }[]>
  customerByNumber(number: number): Promise<AdminCustomerRow | null>
  /** The sign-in address, or null for a dependent. The caller writes the admin log first. */
  loginEmail(userId: string): Promise<string | null>
  /** Everybody, newest first. */
  customers(): Promise<AdminCustomerRow[]>
  /** Requests by state, listings by status and open cards, per profile; one profile when given. */
  workCounts(userId?: string): Promise<Map<string, { requests: Record<string, number>; listings: Record<string, number>; openTasks: number }>>
  /** Millionths-exact dollars per profile in the last 30 and 365 days. */
  spendWindows(now: number): Promise<Map<string, { days30: number; days365: number }>>
  /** By kind, over everybody or one profile. */
  spendKinds(now: number, userId?: string): Promise<{ kind: SpendKind; days30: number; days365: number; runs365: number }[]>
  openTasks(userId: string): Promise<{ kind: string; n: number; oldestAt: number }[]>
  lastScan(userId: string): Promise<{ at: number; status: string; sitesSearched: number; sitesTotal: number } | null>
  /** What was done for one profile since then, newest first, in quarters of an hour: letters, finished requests, listings seen to be gone, sites searched. */
  done(userId: string, since: number): Promise<{ at: number; kind: 'letter' | 'request_done' | 'listing_gone' | 'search'; n: number }[]>
  /** What billing.ts needs to say who has which plan, for everybody at once. Names and invited addresses are left empty. */
  billingRows(): Promise<{ entitlements: EntitlementRecord[]; grants: AccessGrantRecord[]; members: MemberRecord[]; households: HouseholdRecord[] }>
  today(dayStart: number): Promise<{ searches: number; forms: number; signUps: number; audits: number; requestsDone: number; listingsGone: number; letters: number; lettersFailed: number; lastLetterAt: number | null }>
  /** Per site and page, how the tries went. One site when given. Tries our own side stopped, and free audits that failed, do not count. */
  pageTries(now: number, site?: string): Promise<PageTries[]>
  recentTries(site: string, limit: number): Promise<{ at: number; page: TriedPage; outcome: string; reason: string | null; customer: number | null }[]>
  /** Failed tries and events of trouble, newest first. */
  trouble(f: TroubleFilter): Promise<TroubleRow[]>
}

export function createAdminStore(db: Db, cipher: Cipher, now: () => number = Date.now): AdminStore {
  const usd = (micro: unknown) => Number(micro ?? 0) / 1_000_000
  const ms = (v: unknown): number | null => (v == null ? null : Number(v))
  const one = (userId?: string) => (userId === undefined ? sql`` : sql` and user_id = ${userId}`)

  const customerSelect = {
    number: customers.number,
    userId: customers.userId,
    login: sql<boolean>`${user.id} is not null`,
    status: customers.status,
    createdAt: customers.createdAt,
    stopped: sql<boolean>`(${customers.stoppedByPersonAt} is not null or ${customers.authorizationRevokedAt} is not null)`,
    lastRunAt: customers.lastAgentRunAt,
    nextRunAt: customers.nextAgentRunAt,
  }
  const allCustomers = () => db.select(customerSelect).from(customers).leftJoin(user, eq(user.id, customers.userId))

  return {
    async addAdminLog(e) {
      await db.insert(adminLog).values({ at: now(), who: cipher.encrypt(e.who), action: e.action, customerNumber: e.customerNumber ?? null, site: e.site ?? null, reason: e.reason ? cipher.encrypt(e.reason) : null, outcome: e.outcome })
    },

    async listAdminLog(f) {
      const rows = await db
        .select()
        .from(adminLog)
        .where(
          and(
            f.before === undefined ? undefined : lt(adminLog.id, f.before),
            f.since === undefined ? undefined : gte(adminLog.at, f.since),
            f.until === undefined ? undefined : lt(adminLog.at, f.until),
            f.customer === undefined ? undefined : eq(adminLog.customerNumber, f.customer),
            f.actions && inArray(adminLog.action, [...f.actions]),
            f.sites && inArray(adminLog.site, [...f.sites]),
          ),
        )
        .orderBy(desc(adminLog.id))
        .limit(f.limit)
      return rows.map((r) => ({ id: r.id, at: r.at, who: cipher.decrypt(r.who), action: r.action, customer: r.customerNumber, site: r.site, reason: r.reason === null ? null : cipher.decrypt(r.reason), outcome: r.outcome }))
    },

    async customerByNumber(number) {
      const [row] = await allCustomers().where(and(eq(customers.number, number), real(sql`${customers.userId}`)))
      return row ?? null
    },

    async loginEmail(userId) {
      const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId))
      return row?.email ?? null
    },

    customers: () => allCustomers().where(real(sql`${customers.userId}`)).orderBy(desc(customers.createdAt), desc(customers.number)),

    async workCounts(userId) {
      const [requests, listings, tasks] = await Promise.all([
        db.execute<{ user_id: string; state: string; n: number }>(sql`select user_id, state, count(*)::int as n from requests where true${one(userId)} group by 1, 2`),
        db.execute<{ user_id: string; status: string; n: number }>(sql`select user_id, status, count(*)::int as n from people_search_listings where true${one(userId)} group by 1, 2`),
        db.execute<{ user_id: string; n: number }>(sql`select user_id, count(*)::int as n from tasks where status = 'open'${one(userId)} group by 1`),
      ])
      const out = new Map<string, { requests: Record<string, number>; listings: Record<string, number>; openTasks: number }>()
      const of = (id: string) => {
        if (!out.has(id)) out.set(id, { requests: {}, listings: {}, openTasks: 0 })
        return out.get(id)!
      }
      for (const r of requests) of(r.user_id).requests[r.state] = r.n
      for (const r of listings) of(r.user_id).listings[r.status] = r.n
      for (const r of tasks) of(r.user_id).openTasks = r.n
      return out
    },

    async spendWindows(t) {
      const rows = await db.execute<{ user_id: string; m: string; y: string }>(
        sql`select user_id, coalesce(sum(micro_usd) filter (where at >= ${t - 30 * DAY}), 0) as m, sum(micro_usd) as y from spend where at >= ${t - 365 * DAY} group by 1`,
      )
      return new Map([...rows].map((r) => [r.user_id, { days30: usd(r.m), days365: usd(r.y) }]))
    },

    async spendKinds(t, userId) {
      const rows = await db.execute<{ kind: SpendKind; m: string; y: string; n: number }>(
        sql`select kind, coalesce(sum(micro_usd) filter (where at >= ${t - 30 * DAY}), 0) as m, sum(micro_usd) as y, count(*)::int as n from spend where at >= ${t - 365 * DAY}${one(userId)} group by 1 order by 3 desc`,
      )
      return [...rows].map((r) => ({ kind: r.kind, days30: usd(r.m), days365: usd(r.y), runs365: r.n }))
    },

    async openTasks(userId) {
      const rows = await db.execute<{ kind: string; n: number; oldest: string }>(sql`select kind, count(*)::int as n, min(created_at) as oldest from tasks where status = 'open' and user_id = ${userId} group by 1 order by 3`)
      return [...rows].map((r) => ({ kind: r.kind, n: r.n, oldestAt: Number(r.oldest) }))
    },

    async lastScan(userId) {
      const [r] = await db.execute<{ at: string; status: string; searched: number; total: number }>(sql`select started_at as at, status, sites_searched as searched, sites_total as total from people_search_scans where user_id = ${userId} order by started_at desc limit 1`)
      return r ? { at: Number(r.at), status: r.status, sitesSearched: r.searched, sitesTotal: r.total } : null
    },

    async done(userId, since) {
      const rows = await db.execute<{ at: string; kind: 'letter'; n: number }>(sql`
        select max(at) as at, kind, sum(n)::int as n from (
          select at, 'letter' as kind, 1 as n from messages where user_id = ${userId} and direction = 'out' and ref is not null and at >= ${since}
          union all
          select coalesce(closed_at, updated_at), 'request_done', 1 from requests where user_id = ${userId} and state in ('deleted', 'opted_out') and coalesce(closed_at, updated_at) >= ${since}
          union all
          select removed_at, 'listing_gone', 1 from people_search_listings where user_id = ${userId} and status = 'removed' and removed_at >= ${since}
          union all
          select at, 'search', 1 from people_search_results where user_id = ${userId} and outcome in ('found', 'none') and at >= ${since}
        ) x group by kind, at / 900000 order by 1 desc`)
      return [...rows].map((r) => ({ at: Number(r.at), kind: r.kind, n: r.n }))
    },

    async billingRows() {
      const [bought, grants, members, groups] = await Promise.all([
        db.select().from(entitlements),
        db.select().from(accessGrants).orderBy(asc(accessGrants.startsAt)),
        db.select().from(householdMembers),
        db.select().from(households),
      ])
      return {
        entitlements: bought.map((r) => ({ ...r, ...planFrom(r), period: r.period ?? null, source: r.source ?? null })),
        grants: grants.map((r) => ({ id: r.id, codeId: r.codeId, userId: r.userId, ...planFrom(r), startsAt: r.startsAt, expiresAt: r.expiresAt, revokedAt: r.revokedAt, endedAt: r.endedAt })),
        members: members.map((r) => ({ profileId: r.profileId, householdId: r.householdId, role: r.role, kind: r.kind, status: r.status, relationship: r.relationship ?? null, inviteEmail: null, inviteExpiresAt: r.inviteExpiresAt, invitedBy: r.invitedBy, removedAt: r.removedAt, createdAt: r.createdAt })),
        households: groups.map((r) => ({ ...r, plan: planFrom(r).plan, name: '' })),
      }
    },

    async today(start) {
      const id = sql`user_id`
      const [[c], [s], [r], [l], [m], [f], [last], [found], [sent]] = await Promise.all([
        db.execute<{ n: number }>(sql`select count(*)::int as n from customers c join "user" u on u.id = c.user_id where c.created_at >= ${start} and ${real(sql`c.user_id`)}`),
        db.execute<{ n: number }>(sql`select count(*)::int as n from people_search_scans where trigger = 'audit' and started_at >= ${start} and ${real(id)}`),
        db.execute<{ n: number }>(sql`select count(*)::int as n from requests where state in ('deleted', 'opted_out') and coalesce(closed_at, updated_at) >= ${start} and ${real(id)}`),
        db.execute<{ n: number }>(sql`select count(*)::int as n from people_search_listings where status = 'removed' and removed_at >= ${start} and ${real(id)}`),
        db.execute<{ n: number }>(sql`select count(*)::int as n from messages where direction = 'out' and ref is not null and at >= ${start} and ${real(id)}`),
        db.execute<{ n: number }>(sql`select count(*)::int as n from events where kind = 'letter_failed' and at >= ${start} and ${real(id)}`),
        db.execute<{ at: string | null }>(sql`select max(at) as at from messages where direction = 'out' and ref is not null and ${real(id)}`),
        db.execute<{ n: number }>(sql`select count(*)::int as n from people_search_results where outcome in ('found', 'none') and at >= ${start} and ${real(id)}`),
        db.execute<{ n: number }>(sql`select ((select count(*) from people_search_opt_outs where kind = 'opt_out' and not dry_run and outcome = 'submitted' and at >= ${start} and ${real(id)}) + (select count(*) from form_runs where kind <> 'confirm' and outcome = 'submitted' and at >= ${start} and ${real(id)}))::int as n`),
      ])
      return { searches: found!.n, forms: sent!.n, signUps: c!.n, audits: s!.n, requestsDone: r!.n, listingsGone: l!.n, letters: m!.n, lettersFailed: f!.n, lastLetterAt: ms(last!.at) }
    },

    async pageTries(t, site) {
      const rows = await db.execute<{ site: string; page: TriedPage; ok_at: string | null; bad_at: string | null; since: string | null; works_since: string | null; n30: number; w30: number; latest: string[] | null }>(sql`
        with tries as (
          select site, page, outcome, at, outcome in ${WORKED} as worked, row_number() over (partition by site, page order by at desc, id desc) as nth,
            max(at) filter (where outcome in ${WORKED}) over (partition by site, page) as last_ok, max(at) filter (where outcome not in ${WORKED}) over (partition by site, page) as last_bad
          from ${TRIES} t where page <> 'audit' and (reason is null or reason not in ${OURS}) and ${real(sql`user_id`)}${site === undefined ? sql`` : sql` and site = ${site}`}
        )
        select site, page,
          max(at) filter (where worked) as ok_at, max(at) filter (where not worked) as bad_at,
          min(at) filter (where not worked and at > coalesce(last_ok, 0)) as since,
          min(at) filter (where worked and at > coalesce(last_bad, 0)) as works_since,
          count(*) filter (where at >= ${t - 30 * DAY})::int as n30, count(*) filter (where worked and at >= ${t - 30 * DAY})::int as w30,
          array_agg(outcome order by nth) filter (where nth <= 10 and at >= ${t - 14 * DAY}) as latest
        from tries group by site, page`)
      return [...rows].map((r) => ({ site: r.site, page: r.page, lastSuccessAt: ms(r.ok_at), lastFailureAt: ms(r.bad_at), failingSince: ms(r.since), workingSince: ms(r.works_since), days30: { tries: r.n30, worked: r.w30 }, latest: r.latest ?? [] }))
    },

    async recentTries(site, limit) {
      const rows = await db.execute<{ at: string; page: TriedPage; outcome: string; reason: string | null; number: number | null }>(sql`
        select t.at, t.page, t.outcome, t.reason, c.number from ${TRIES} t left join customers c on c.user_id = t.user_id
        where t.site = ${site} and ${real(sql`t.user_id`)} order by t.at desc, t.id desc limit ${limit}`)
      return [...rows].map((r) => ({ at: Number(r.at), page: r.page, outcome: r.outcome, reason: r.reason, customer: r.number }))
    },

    async trouble(f) {
      if (!f.kinds.length) return []
      const kinds = sql.join(f.kinds.map((k) => sql`${k}`), sql`, `)
      const rows = await db.execute<{ id: string; at: string; kind: string; site: string | null; number: number | null; outcome: string | null; reason: string | null }>(sql`
        select x.id, x.at, x.kind, x.site, c.number, x.outcome, x.reason from (
          select t.id, t.at, t.user_id, case t.page when 'search' then 'search_failed' when 'audit' then 'audit_failed' when 'opt_out' then 'opt_out_failed' when 'confirm' then 'confirm_failed' else 'form_failed' end as kind, t.site, t.outcome, t.reason
            from ${TRIES} t where t.outcome not in ${WORKED}
          union all
          select e.id, e.at, e.user_id, e.kind, 'broker:' || r.broker_id, null, null from events e left join requests r on r.ref = e.ref and r.user_id = e.user_id
        ) x left join customers c on c.user_id = x.user_id
        where x.kind in (${kinds}) and x.at >= ${f.since} and ${real(sql`x.user_id`)}
          ${f.until === undefined ? sql`` : sql`and x.at < ${f.until}`}
          ${f.sites === undefined ? sql`` : f.sites.length ? sql`and x.site in (${sql.join(f.sites.map((k) => sql`${k}`), sql`, `)})` : sql`and false`}
          ${f.customer === undefined ? sql`` : sql`and c.number = ${f.customer}`}
          ${f.before === undefined ? sql`` : sql`and (x.at, x.id) < (${f.before.at}::bigint, ${f.before.id}::text)`}
        order by x.at desc, x.id desc limit ${f.limit}`)
      return [...rows].map((r) => ({ id: r.id, at: Number(r.at), kind: r.kind, site: r.site, customer: r.number, outcome: r.outcome, reason: r.reason }))
    },
  }
}
