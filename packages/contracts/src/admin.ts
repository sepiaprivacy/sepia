// The admin panel (docs/admin.md): what /api/admin answers and takes. For the people who run the service, on the hosted
// service only. Customers appear by their number: no name, address or text of theirs is in anything here, except the one
// address `CustomerEmail` carries after a typed reason.
//
// Times are milliseconds. Money is US dollars.

import { z } from 'zod'
import type { SiteCheckReason, SiteCheckResult } from './site-check.ts'

export const ADMIN_ROUTES = {
  access: 'GET /api/admin/access', // -> AdminAccess: may this session use the panel?
  overview: 'GET /api/admin/overview?since=', // -> AdminOverview
  sites: 'GET /api/admin/sites?state=&kind=&q=', // -> AdminSites
  site: 'GET /api/admin/sites/:key', // -> AdminSiteDetail. Encode the key: it has a colon in it.
  siteScreenshot: 'GET /api/admin/sites/:key/check.png', // -> the latest check's picture of the site's own public page
  siteCheck: 'POST /api/admin/sites/:key/check', // -> 202 AdminSiteCheckStarted; 404 for a broker (only people-search sites are checked); 409 `site_checks_off`, `site_check_busy` (another check runs) or `browsers_busy` (the site was not visited)
  customers: 'GET /api/admin/customers?plan=&work=&show=&sort=&number=&page=', // -> AdminCustomers
  customer: 'GET /api/admin/customers/:number', // -> AdminCustomerDetail. Written to the admin log.
  customerEmail: 'POST /api/admin/customers/:number/email', // AdminReasonInput -> AdminCustomerEmail. Written to the admin log.
  money: 'GET /api/admin/money', // -> AdminMoney
  activity: 'GET /api/admin/activity?kind=&site=&customer=&from=&until=&cursor=', // -> AdminActivity: the logs and the admin log as one list
  playbook: 'GET /api/admin/playbook', // -> AdminPlaybook (admin-playbook.ts)
  playbookCompany: 'GET /api/admin/playbook/:key', // -> AdminPlaybookCompany. Encode the key.
  playbookTell: 'POST /api/admin/playbook/:key/facts', // AdminPlaybookTellInput -> AdminPlaybookTold. Written to the admin log.
  playbookDecide: 'POST /api/admin/playbook/:key/decisions', // AdminPlaybookDecideInput -> AdminPlaybookCompany. Written to the admin log.
  letters: 'POST /api/admin/letters', // AdminLettersInput -> AdminLetters. Written to the admin log.
} as const

/**
 * What a call without access gets: 404 `not_found`, the answer for a path that does not exist, whoever asks and whatever
 * is wrong. One exception: somebody on the list whose sign-in is too old gets 401 with this error, and has to sign in again.
 */
export const ADMIN_SIGN_IN_AGAIN = 'sign_in_again'
/** How long after signing in the panel can be used. */
export const ADMIN_SESSION_HOURS = 12

export interface AdminAccess {
  ok: true
  /** From then on the panel asks to sign in again. */
  signInAgainAt: number
}

// ───────────── overview ─────────────

export interface AdminLetters {
  /**
   * `going`: letters go out. `held`: somebody put them on hold. `refused`: the mail provider refuses to send. `waiting`: the
   * email plan is nearly used up, and what is left is for sign-in links.
   */
  state: 'going' | 'held' | 'refused' | 'waiting'
  /** Set while they are on hold. */
  hold: {
    since: number | null
    reason: string | null
    /** The hold is OUTBOUND_PAUSED in the environment: the panel cannot end it. */
    environment: boolean
  } | null
}

export interface AdminAlert {
  id: string
  title: string
  detail: string
}

export interface AdminOverview {
  now: number
  letters: AdminLetters & { /** From the same moment as `today`. */ today: number; lastSentAt: number | null; failedToday: number }
  /** Every email that went out this calendar month. `plan`: null when MAIL_PLAN_PER_MONTH is not set. */
  email: { month: number; plan: number | null }
  /** The health check, run when the page was asked for (at most once a minute). `list` null: it could not be run. */
  alerts: { checkedAt: number; list: AdminAlert[] | null }
  /** `lastGoodAt` null: none is on record. `failed`: the newest one did not finish. */
  backup: { lastGoodAt: number | null; failed: boolean }
  /** What Sepia gave up on and nothing moves but the operator: stuck requests, and listings whose removal failed. */
  waits: { stuck: { n: number; oldestAt: number | null }; gaveUp: { n: number; oldestAt: number | null } }
  /** Since `since`, the start of the reader's own day. Without it, since the UTC day began. */
  today: {
    /** People-search sites searched for somebody, that answered. */
    searches: number
    /** Web forms and opt-outs that were sent. */
    forms: number
    signUps: number
    /** Free audits started. */
    audits: number
    /** Requests a broker finished (deleted, or opted out). */
    requestsDone: number
    /** People-search listings seen to be gone. */
    listingsGone: number
  }
  /** What we learned about companies and staff have to look at before it counts. */
  playbook: { waiting: number }
  /** In the UTC day, which is what the stop goes by. `stopUsd`: the daily stop for everybody together (SPEND_CAP_GLOBAL_DAY_USD). null: none is set. */
  ai: { todayUsd: number; stopUsd: number | null }
}

// ───────────── sites ─────────────

/** `not_checked`: nobody tried it lately, or only our own side failed. */
export const ADMIN_SITE_STATES = ['working', 'human_check', 'turns_away', 'changed', 'not_checked'] as const
export type AdminSiteState = (typeof ADMIN_SITE_STATES)[number]
export const ADMIN_SITE_KINDS = ['people_search', 'broker_form'] as const
export type AdminSiteKind = (typeof ADMIN_SITE_KINDS)[number]

/** Tries in a window, without those our own side stopped. */
export interface AdminTries {
  tries: number
  worked: number
}

/** How one page of a site does, from the real work done on it. */
export interface AdminPageHealth {
  state: AdminSiteState
  /** Since when it does not work: the first failure after the last time it did. null: it works, nobody knows, or it goes on and off. */
  since: number | null
  /** Since when it works without a failure in between. null: it does not work, it goes on and off, or nobody knows since when. */
  workingSince: number | null
  /** The last time it worked and failed. For a people-search site's search, checks count here too. */
  lastSuccessAt: number | null
  lastFailureAt: number | null
  days30: AdminTries
}

/** A visit to the site's own public search page, with no name typed and no customer's data (docs/admin.md "Site checks"). */
export interface AdminSiteCheck {
  /** The latest visit. */
  at: number
  /** `works`: it opens and the search form can be read. `our_error`: our side failed, which says nothing about the site. */
  result: SiteCheckResult
  /** Why, as a fixed word. null when it works. */
  reason: SiteCheckReason | null
  /** The latest visit that did not fail on our side: when, what it found and why. This decides the state. null: none yet. */
  site: { at: number; result: Exclude<SiteCheckResult, 'our_error'>; reason: SiteCheckReason | null } | null
  /** The first failed check after the last good one. null: the last one was good. */
  failingSince: number | null
  lastGoodAt: number | null
  /** When the result last became another one. Checks that failed on our side do not count, here and below. */
  lastChangeAt: number | null
  failedInARow: number
  /** There is a picture of the visit in `site` (`ADMIN_ROUTES.siteScreenshot`). */
  screenshot: boolean
}

export interface AdminSite extends AdminPageHealth {
  /** `ps:<site id>` or `broker:<broker id>`. */
  key: string
  kind: AdminSiteKind
  name: string
  domain: string | null
  /** People-search sites: how the opt-out form does. The fields above are about the search. null for a broker's form. */
  optOut: AdminPageHealth | null
  /** The latest check. null until there is one. */
  check: AdminSiteCheck | null
  /** Why the site is not searched, for one that cannot be. */
  note: string | null
}

export interface AdminSites {
  /** Over every site, whatever the filter. */
  counts: Record<AdminSiteState, number>
  /** SITE_CHECKS is on: sites are checked, and "check now" works for people-search sites. */
  checksOn: boolean
  sites: AdminSite[]
  /** Domains from web searches that look like people-search sites and are not in our catalog, the most seen first. The domain only: nobody's data. */
  unknown: { domain: string; /** In how many rounds of searching. */ seen: number }[]
}

/** `audit`: a free audit that did not work. It reads by plain code only, so it says nothing about the site and is in no count. */
export type AdminPage = 'search' | 'audit' | 'opt_out' | 'confirm' | 'form'

export interface AdminSiteDetail extends AdminSite {
  /** The newest tries, newest first. */
  recent: { at: number; page: AdminPage; outcome: string; reason: string | null; customer: number | null }[]
  /** The page a check opens. null: checks are off, or this site is not checked. */
  checkPage: string | null
  optOutRoute: {
    /** The page the opt-out starts on. */
    url: string | null
    needsListingUrl: boolean | null
    needsAccount: boolean | null
    confirmation: 'email_link' | 'phone' | 'none' | null
    /** Details the form will not go without. */
    requires: string[]
    /** When somebody last read the site's own pages (YYYY-MM-DD). */
    readAt: string | null
  }
  /**
   * PROOF GOES HERE. What a try left behind (the address, the page's own words, a picture) belongs in this field and nowhere
   * else. Always null today. It shows customers' details, so opening it has to be written to the admin log.
   */
  proof: null
}

export interface AdminSiteCheckStarted {
  started: true
}

// ───────────── the investigator ─────────────

/** How it does over all customers in the last `days` days. Counts and dollars: no person and no reason text. It has no page of its own (docs/admin.md). */
export interface AdminAgent {
  days: number
  /** People whose case it worked on. */
  cases: number
  /** Searches under way now. `stuck`: those that should have ended by their own time limit. */
  running: number
  stuck: number
  /** Steps handed out. */
  steps: number
  /** Steps it asked for and code did not allow, by the rule they met. Asked for again, one counts again. */
  refused: { why: string; n: number }[]
  /** Cards with a step only the customer can take that nobody answered yet. */
  handedOver: { n: number; oldestAt: number | null }
  /** Forms and links that may have been sent, with nothing yet that shows it. */
  unsettled: number
  /** Model money for the people it worked on: searching, choosing, checking and opt-outs. */
  usd: number
}

// ───────────── customers ─────────────

export const ADMIN_PLAN_KINDS = ['bought', 'code', 'given', 'test', 'covered', 'open', 'free'] as const
/**
 * `code`: an access code. `given`: a grant made at the store. `test`: a test purchase. `covered`: the plan of `payer` covers
 * them. `open`: BILLING_MODE=beta, everybody has everything. `free`: the audit only.
 */
export type AdminPlanKind = (typeof ADMIN_PLAN_KINDS)[number]

export const ADMIN_WORK_STATES = ['setting_up', 'audit_only', 'working', 'ai_waits', 'paused', 'stopped', 'leaving'] as const
/**
 * `ai_waits`: at a limit on AI work, letters go on. `paused`: they paused it. `stopped`: they withdrew the authorization or
 * said stop. `leaving`: the account is being deleted.
 */
export type AdminWorkState = (typeof ADMIN_WORK_STATES)[number]

/** `stuck`: requests we could not finish. `gave_up`: listings whose removal we gave up on. `ai_waits`: AI work stands still at a limit. `loss`: they pay, and cost more than that. */
export const ADMIN_TROUBLES = ['stuck', 'gave_up', 'ai_waits', 'loss'] as const
export type AdminTrouble = (typeof ADMIN_TROUBLES)[number]

export interface AdminCustomer {
  number: number
  /** `dependent`: a person without a sign-in, managed by another customer. */
  kind: 'login' | 'dependent'
  /** YYYY-MM. */
  joined: string
  plan: AdminPlanKind
  /** How many people the plan is for. 0 without a plan of their own. */
  people: number
  /** The customer whose plan covers this one. */
  payer: number | null
  work: AdminWorkState
  counts: {
    requests: number
    /** Deleted, or opted out. */
    requestsDone: number
    requestsStuck: number
    listings: number
    listingsGone: number
    /** Their removal was given up on. */
    listingsFailed: number
    /** Cards that wait for the customer. */
    openTasks: number
  }
  /** Their own AI work in the last 30 and 365 days, the windows the limits look at. */
  ai: { days30Usd: number; days365Usd: number }
  /** What they pay in a year, what they cost and what is left (`AdminCustomerDetail.result`). null: another customer's plan pays for them. `paysUsd` null: a price we do not know. */
  money: { paysUsd: number | null; costUsd: number; leftUsd: number | null } | null
  /** What needs a look. Empty: nothing. */
  trouble: AdminTrouble[]
}

/** `newest`: the newest first, after those that need a look when everybody is listed. */
export const ADMIN_CUSTOMER_SORTS = ['newest', 'ai'] as const
/** `trouble`: any. The others: only that one. */
export const ADMIN_CUSTOMER_SHOWS = ['trouble', 'stuck', 'gave_up', 'paying'] as const
export type AdminCustomerShow = (typeof ADMIN_CUSTOMER_SHOWS)[number]
export const ADMIN_CUSTOMERS_PER_PAGE = 50

export interface AdminCustomers {
  /** Over everybody, whatever the filter. */
  all: { customers: number; paying: number; trouble: number }
  /** The operator set what a sale costs. Without it no customer's cost holds the store and card fees. */
  feesSet: boolean
  /** null: it worked on nobody. */
  agent: AdminAgent | null
  total: number
  /** From 1. */
  page: number
  pages: number
  customers: AdminCustomer[]
}

/** What a customer pays. Prices are the ones in the code (core `planPriceUsd`), not read from a store. */
export interface AdminPays {
  /** How many people the plan they pay for is for. A code can give them a bigger one beside it. 0: they pay nothing. */
  people: number
  /** null: they pay, and the price is not one we know (a monthly plan). 0: nothing. */
  yearUsd: number | null
  store: 'app_store' | 'play_store' | 'web' | 'other' | null
  endsAt: number | null
  renews: boolean
}

export interface AdminCustomerDetail extends AdminCustomer {
  progress: {
    requests: Record<string, number>
    listings: Record<string, number>
    lastRunAt: number | null
    nextRunAt: number | null
    lastScan: { at: number; status: string; sitesSearched: number; sitesTotal: number } | null
  }
  openTasks: { kind: string; n: number; oldestAt: number }[]
  /**
   * What was done for them in the last 90 days, newest first, counted per quarter of an hour, so that it falls into the reader's own days. `search`: sites
   * searched. Without the broker or the site: where somebody was listed is theirs.
   */
  done: { at: number; kind: 'letter' | 'request_done' | 'listing_gone' | 'search'; n: number }[]
  /** The newest ones, newest first. */
  failures: AdminLogRow[]
  limits: {
    /** Their own. null: no limit. */
    days30Usd: number | null
    days365Usd: number | null
    /** The limit the people on the plan share, and what they used of it together. null: they share none. */
    shared: { people: number; days30Usd: number; days30LimitUsd: number | null; days365Usd: number; days365LimitUsd: number | null } | null
    /** Why AI work waits. null: it does not. */
    stop: 'month' | 'year' | 'household_month' | 'household_year' | 'global_day' | null
  }
  aiByKind: { kind: AdminSpendKind; days30Usd: number; days365Usd: number; runs365: number }[]
  pays: AdminPays
  /**
   * An estimate over a year: what they pay, less the costs of the sale and the AI work of the last 365 days that their plan
   * paid for, also for people it no longer covers. null for a customer whose work another customer's plan pays for, and when the price is not known.
   */
  result: { incomeUsd: number; saleCostsUsd: number | null; aiUsd: number; leftUsd: number } | null
}

/** Shows only the address, and only for a customer with a sign-in. */
export interface AdminCustomerEmail {
  number: number
  email: string
}

/** Letters that are drawn as nothing. */
const BLANK_LETTERS = /[\u115F\u1160\u3164\uFFA0]/g
/** It is kept for good, so it has to say something: no invisible characters, and three letters or digits at least. */
const reason = z
  .string()
  .trim()
  .min(5)
  .max(200)
  .refine((s) => !/\p{C}/u.test(s), 'must not hold control or invisible characters')
  .refine((s) => (s.replace(BLANK_LETTERS, '').match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 3, 'must have a few letters or digits')
export const AdminReasonInput = z.object({ reason })
export type AdminReasonInput = z.infer<typeof AdminReasonInput>

/** `confirm`: the person was asked "are you sure" and said yes. */
export const AdminLettersInput = z.object({ hold: z.boolean(), reason, confirm: z.literal(true) })
export type AdminLettersInput = z.infer<typeof AdminLettersInput>

// ───────────── money ─────────────

/** `lead`: the model that chooses the next step of a case, and the one that checks a page for it. */
export type AdminSpendKind = 'turn' | 'form' | 'scan' | 'research' | 'opt_out' | 'lead' | 'strategy'

/** Everything here is an estimate: list prices, before tax and refunds, and only the costs that are named. */
export interface AdminMoney {
  estimate: true
  paying: {
    customers: number
    /** What they pay in a year, at list prices. */
    yearUsd: number
    monthUsd: number
    byPlan: { people: number; store: 'app_store' | 'play_store' | 'web' | 'other'; customers: number; yearUsd: number }[]
    /** Paying customers whose price is not known (a monthly plan). They are in `customers` and not in the sums. */
    priceUnknown: number
  }
  /** Customers with a plan who pay nothing, by why. `code`: access codes. */
  unpaid: { code: number; given: number; test: number; covered: number; open: number }
  free: number
  ai: { todayUsd: number; days30Usd: number; days365Usd: number; byKind: { kind: AdminSpendKind; days30Usd: number; days365Usd: number }[] }
  /** The people the investigator worked on in the last 30 days, and the AI work that took. null: nobody. */
  cases: { n: number; usd: number } | null
  /** What the operator set in the environment. null: not set, and then it is in no sum. */
  costs: { fixedMonthUsd: number | null; perSaleUsd: number | null; perSalePercent: number | null }
  /** A month: income, less what sales, the service and the last month of AI work take. */
  result: { incomeUsd: number; saleCostsUsd: number | null; fixedUsd: number | null; aiUsd: number; leftUsd: number }
}

// ───────────── logs ─────────────

/** Things that did not go to plan. The first five are failed tries, the rest are events by their own name. */
export const ADMIN_LOG_KINDS = [
  'search_failed', 'audit_failed', 'opt_out_failed', 'confirm_failed', 'form_failed',
  'agent_error', 'agent_budget', 'spend_cap', 'scan_cap', 'browser_outage', 'request_stuck',
  'letter_failed', 'letter_bounced', 'reminder_undelivered', 'reply_address_dead',
  'mail_unverified', 'mail_set_aside', 'reply_held', 'reply_unclear', 'reply_dropped',
  'ps_handoff', 'ps_opt_out_failed', 'ps_opt_out_unconfirmed', 'ps_confirmation_missing', 'ps_id_refused',
] as const
export type AdminLogKind = (typeof ADMIN_LOG_KINDS)[number]

export interface AdminLogRow {
  at: number
  kind: AdminLogKind
  /** The site or broker it was about, as in `AdminSite.key`. null: about none, or the event does not say which. */
  site: string | null
  siteName: string | null
  customer: number | null
  outcome: string | null
  /** A short fixed word. */
  reason: string | null
}

export const ADMIN_ACTIONS = ['customer_opened', 'email_revealed', 'letters_held', 'letters_resumed', 'site_check', 'playbook_told', 'playbook_approved', 'playbook_declined'] as const
export type AdminAction = (typeof ADMIN_ACTIONS)[number]

/** One line of the permanent admin log. */
export interface AdminActionRow {
  id: number
  at: number
  /** The address the employee signed in with. */
  who: string
  action: AdminAction
  customer: number | null
  /** The site or, for the playbook, the company. */
  site: string | null
  /** Its name. Only with the playbook's actions: most companies there are in no list of sites. */
  siteName?: string | null
  reason: string | null
  /** `asked`: written before something is changed; the line after it says how it ended. `refused`: not allowed, or no reason given. */
  outcome: 'asked' | 'done' | 'refused' | 'not_found' | 'failed'
}

/** The logs and the admin log in one list, newest first. */
export interface AdminActivity {
  rows: ({ log: 'trouble' } & AdminLogRow | { log: 'admin' } & AdminActionRow)[]
  /** Ask with this for the ones before. null: there are none. */
  next: string | null
  /** Error lines this API process logged in the last hour, by message. Messages are fixed sentences without details. */
  errors: { message: string; n: number }[]
}

// ───────────── what the lists can be asked ─────────────

/** As it is written in a path or a query. */
export const AdminCustomerNumber = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).refine((n) => n <= 2_147_483_647)
const number = AdminCustomerNumber
/** A filter left empty is no filter. */
const empty = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional())
export const AdminSitesQuery = z.object({ state: empty(z.enum(ADMIN_SITE_STATES)), kind: empty(z.enum(ADMIN_SITE_KINDS)), q: empty(z.string().max(100)) })
export const AdminCustomersQuery = z.object({ plan: empty(z.enum(ADMIN_PLAN_KINDS)), work: empty(z.enum(ADMIN_WORK_STATES)), number: empty(number), show: empty(z.enum(ADMIN_CUSTOMER_SHOWS)), sort: empty(z.enum(ADMIN_CUSTOMER_SORTS)), page: empty(number) })
const time = z.string().regex(/^\d{1,15}$/).transform(Number)
/** A few values with commas between them. */
const some = <T extends z.ZodType<unknown, string>>(one: T) => z.string().transform((v) => v.split(',')).pipe(z.array(one).max(60))
export const AdminOverviewQuery = z.object({ since: empty(time) })
export const AdminActivityQuery = z.object({
  kind: empty(some(z.enum([...ADMIN_LOG_KINDS, ...ADMIN_ACTIONS]))),
  site: empty(some(z.string().max(100))),
  customer: empty(number),
  from: empty(time),
  until: empty(time),
  /** The time of the last line shown, then where each of the two lists was left: `<at>~<at>.<id>~<id>`. */
  cursor: empty(z.string().regex(/^\d{1,15}~(\d{1,15}\.[A-Za-z0-9_-]{1,80})?~\d{0,10}$/)),
})
