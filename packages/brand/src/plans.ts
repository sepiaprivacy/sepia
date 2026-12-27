// Sepia Privacy's plan and what it includes: the one source for the pricing page, the paywall and docs/PRICING.md. There
// is one plan. It covers one person, and people are added to it. The numbers (prices, how many people) are a start and
// live in one place: packages/core/src/plan.ts.
//
// The honesty rule: a row says only what the code does today. A row for something not built is marked `soon`. A row
// for something built but not yet proven on real sites says "in testing" in its cells. To add a feature, add a row
// marked `soon` and take the flag off in the commit that ships it; every surface picks it up.
//
// Numbers that come from data (how many brokers, how many people-search sites the audit reads) are never typed here:
// the site and the app compute them from packages/broker-data and say them next to these rows.

import { MAX_PEOPLE, PLAN_NUMBERS, PLAN_SIZES, planPriceUsd } from '@sepia/core'

/** Built and running, but not proven on enough real sites to promise a result. */
export const TESTING = 'in testing'
/**
 * The same limit as the phone apps say it. A store takes finished apps only, and "testing" reads as an unfinished one, so
 * there the limit itself stands in the cell. It claims no more than `TESTING` does.
 */
export const SOME_SITES = 'some sites'

export type PlanId = 'free' | 'sepia' | 'self'

export interface PlanInfo {
  id: PlanId
  name: string
  /** For the plan that is sold: what the first person costs. `SIZES` has the whole of it. */
  price: string
  /** Shown under the price, e.g. "billed yearly". */
  priceNote: string
  tagline: string
  people: string
  cta: string
  /** Drawn with more weight: the plan that includes removal. */
  highlight?: boolean
}

/** The badge on the highlighted plan. A fact about the plan, never a popularity claim. */
export const HIGHLIGHT_LABEL = 'Removal included'

export const PLANS: PlanInfo[] = [
  { id: 'free', name: 'Free audit', price: '$0', priceNote: 'no card', tagline: 'Search for listings about you on the people-search sites Sepia can search with plain code.', people: 'You', cta: 'Run my free audit' },
  { id: 'sepia', name: 'Sepia Privacy', price: `$${PLAN_NUMBERS.firstUsd}/year`, priceNote: 'billed yearly', tagline: 'Sepia writes to the brokers on its list and follows up on each request.', people: `1 to ${MAX_PEOPLE} people`, cta: 'Start removal', highlight: true },
  { id: 'self', name: 'Self-hosted', price: 'Free', priceNote: 'open source', tagline: 'Run the whole thing yourself. Your machine, your keys.', people: 'You', cta: 'View the source' },
]

/** What one plan costs a year for each number of people it can cover. */
export const SIZES: readonly { people: number; usd: number; price: string }[] = PLAN_SIZES.map((people) => ({ people, usd: planPriceUsd(people), price: `$${planPriceUsd(people)}/year` }))
/** What each person added costs: "$49/year". */
export const ADDED_PRICE = `$${PLAN_NUMBERS.addedUsd}/year`

/** The whole price in one sentence, everywhere the same. */
export const PRICE_LINE = `$${PLAN_NUMBERS.firstUsd} a year for one person, and $${PLAN_NUMBERS.addedUsd} a year for each person you add, up to ${MAX_PEOPLE} people in total.`
/**
 * What is never charged, with what limits it in the same sentence. `mark`: how the feature table marks the new opt-outs, and a
 * phone app has its own word for that (`SOME_SITES`). packages/brand/test/plans.test.ts holds it to those rows.
 */
export const noExtras = (mark: string = TESTING): string => `You are never charged per removal. Letters and follow-ups are in the plan, and so is a new opt-out when a people-search listing comes back (${mark}, and within a limit on AI work). It renews each year at the same price until you cancel.`
export const NO_EXTRAS = noExtras()
/** Beside every button that sells the plan: what the limit on AI work does. The whole of it is in `LIMITS`. */
export const AI_LIMIT_LINE = 'There is a limit on AI work, which the people on a plan share. At the limit, reading replies, web forms and scans wait until there is room. Letters and deadlines continue.'
/** Who can be added, everywhere the same. The code asks for no address and no relation. */
export const ANYBODY = 'They do not have to live with you or be related to you.'

/**
 * How fast the first letters and web forms go out on a plan, per person per day. These mirror the agent's defaults
 * (packages/agent/src/config.ts); apps/api/test/pace-copy.test.ts fails if the two drift apart.
 */
export const PACE = { lettersPerDay: 20, formsPerDay: 5 } as const

/** true = included, false = not included, string = included with a note. */
export type Cell = boolean | string

export interface Feature {
  group: 'See it' | 'Remove it' | 'Follow through' | 'Proof and control'
  label: string
  plans: Record<PlanId, Cell>
  /** Not shipped yet: shown as "Coming soon". */
  soon?: boolean
}

export const SOME_SITES_NOTE = 'It does not work on every site. A site can block it, and then it is tried again.'

/**
 * Where the iPhone and Android apps stand. `none`: there are none to have. `review`: sent to the stores, and their reviewers
 * read our pages, so no page says that there are none. `out`: in the stores. Change it in one commit with the table in
 * docs/PRICING.md (docs/mobile-release.md, step 6).
 */
export type PhoneApps = 'none' | 'review' | 'out'
export const PHONE_APPS = 'none' as PhoneApps
/** What the home page says beside the picture of the app. */
export const phoneAppsLine = (s: PhoneApps = PHONE_APPS): string => ({ none: 'Sepia is a web app today. Phone apps come later.', review: 'Sepia is a web app today. The iPhone and Android apps are in review.', out: 'Sepia runs on the web and in the phone apps.' })[s]
/** What the plans say under their limits. Null once there are apps. */
export const phoneAppsLimit = (s: PhoneApps = PHONE_APPS): string | null => ({ none: 'There are no iPhone or Android apps yet. The web app works in a phone browser.', review: 'The iPhone and Android apps are in review and not in the stores yet. The web app works in a phone browser.', out: null })[s]

const all = (v: Cell): Record<PlanId, Cell> => ({ free: v, sepia: v, self: v })
const paid = (v: Cell = true): Record<PlanId, Cell> => ({ free: false, sepia: v, self: v })

export const FEATURES: Feature[] = [
  { group: 'See it', label: 'Audit of the people-search sites Sepia can search with plain code', plans: all(true) },
  // Only the listing screenshots are shown to the customer. The results-page screenshot is saved, and no screen or
  // export shows it yet, so the row does not offer it.
  { group: 'See it', label: 'A screenshot of up to 3 listings per site that may be you', plans: all(true) },
  { group: 'See it', label: 'Every site named in your report, including the ones not scanned', plans: all(true) },
  { group: 'See it', label: 'Search of the other people-search sites in the catalog', plans: paid(TESTING) },
  { group: 'See it', label: 'Data breach check for your emails', plans: all(true), soon: true },

  { group: 'Remove it', label: 'A deletion letter to every broker on Sepia’s list that takes email', plans: paid() },
  { group: 'Remove it', label: 'Reads replies and answers ID demands, “can’t find you” and refusals', plans: paid() },
  { group: 'Remove it', label: 'Never asks for an ID document, and never sends one', plans: all(true) },
  { group: 'Remove it', label: 'A private Sepia mailbox for broker replies', plans: { free: false, sepia: true, self: 'your own mailbox' } },
  { group: 'Remove it', label: 'Web forms for brokers that take no email', plans: paid(TESTING) },
  // On the hosted service PEOPLE_SEARCH_MODE defaults to `approve`: the person confirms a listing, then Sepia submits
  // the site's opt-out. Run yourself, the default is dry_run until you change it (docs/self-host.md).
  { group: 'Remove it', label: 'People-search opt-outs, after you confirm a listing is you', plans: paid(TESTING) },

  { group: 'Follow through', label: 'Deadlines tracked, with a reminder and a final notice, where a privacy law sets one', plans: paid() },
  // A site's turn comes about 90 days after its last search, and removal work goes first (docs/spend-limits.md "How often a site is
  // searched again"). So no copy says that the sites are searched every month. In testing: many sites still turn the
  // search away.
  { group: 'Follow through', label: 'People-search sites searched again about every three months, sooner after a removal or a return', plans: paid(TESTING) },
  { group: 'Follow through', label: 'A listing that comes back after an opt-out is opened again', plans: paid(TESTING) },
  // One packet per regulator: dated letters, delivery records, replies, the regulator's filing link
  // (apps/api/src/complaints.ts). Sepia never files: the customer does.
  { group: 'Follow through', label: 'Complaint packet for the regulator, ready for you to file', plans: paid() },

  { group: 'Proof and control', label: 'Every letter and reply in your dashboard', plans: paid() },
  { group: 'Proof and control', label: 'A log of what your agent did', plans: paid() },
  { group: 'Proof and control', label: 'Pause, data export and account deletion', plans: all(true) },
  { group: 'Proof and control', label: 'Web app', plans: all(true) },
  { group: 'Proof and control', label: 'iPhone and Android apps', plans: PHONE_APPS === 'review' ? { free: 'in review', sepia: 'in review', self: false } : { free: true, sepia: true, self: false }, ...(PHONE_APPS === 'none' ? { soon: true } : {}) },
  { group: 'Proof and control', label: 'People covered', plans: { free: '1', sepia: `1 to ${MAX_PEOPLE}`, self: '1 per install' } },
]

/** Is the row matching this label still marked `soon`? Copy elsewhere asks the table instead of repeating its state. */
export const isSoon = (label: RegExp): boolean => FEATURES.some((f) => f.soon === true && label.test(f.label))
/** Is the complaint packet still marked as not built? (It is built: see the row above.) */
export const packetSoon = (): boolean => isSoon(/complaint packet/i)
/** Are people-search opt-outs still marked as not sent on the hosted service? (They are sent: see the row above.) */
export const optOutsSoon = (): boolean => isSoon(/^People-search opt-outs/)

/**
 * How often people-search sites are searched again, in the one sentence every page uses. It is what the scheduler
 * does and what the limits have room for; `apps/site/test/honesty.test.ts` holds it to both and bans the monthly claim that stood here.
 */
export const SEARCHED_AGAIN = 'People-search sites are searched again about every three months, and sooner where a listing was just removed or came back. Removal work goes first, and some sites turn the search away.'

/** What Sepia cannot do yet, said plainly wherever the plans are sold. Each line is checked against the code. */
export const LIMITS: string[] = [
  'It cannot promise that a broker deletes you. Brokers can refuse, ignore a letter or collect your data again.',
  'It cannot promise to get through a site’s human check (CAPTCHA). When a check stops a form, the attempt is recorded and tried again later.',
  'It does not file regulator complaints. You file them yourself.',
  'It does not ask a broker again once that broker has answered. Only people-search sites are searched again: about every three months, sooner where a listing was just removed or came back, and some sites turn every search away. Removal goes first, so searching again waits while replies, web forms and opt-outs need the AI limit, or once scans have used their part of it. Until there is room, only the few sites plain code can read are searched.',
  'It works within a limit on AI use per person. The people on one plan also share a limit, which grows with each person added, so there can be less AI work for each of them than on a plan for one. At a limit, reading replies, web forms and scans wait until there is room. Letters and deadlines continue, and your activity log says so.',
  optOutsSoon()
    ? 'It does not send people-search opt-outs yet. It finds the listings and shows them to you. It will not be able to finish an opt-out that needs a phone call, a text message or an account on the site.'
    : 'It cannot finish an opt-out that needs a phone call, a text message or an account on the site.',
]
// A limit that goes away once the apps are out.
const noApps = phoneAppsLimit()
if (noApps) LIMITS.push(noApps)

export interface Competitor {
  name: string
  /** Cheapest plan that removes data, per person per year. */
  price: string
  coverage: string
  family: string
  openSource: boolean
  rescans: string
  /** The vendor's own page the figures were read from. */
  source?: string
  /** The day someone read `source` and checked every figure in the row (YYYY-MM-DD). */
  checkedAt?: string
}

/**
 * Other removal services. These figures were collected from third-party reviews in December 2026 and nobody has
 * checked them against the vendors' own pages. A row is published only once it has `source` (the vendor's own page)
 * and `checkedAt`: see `comparison()`. Until then no surface shows the table.
 */
export const COMPETITORS: Competitor[] = [
  { name: 'EasyOptOuts', price: '$20', coverage: '~200 people-search sites', family: 'No family plan', openSource: false, rescans: '3 times a year' },
  { name: 'Optery', price: '$39 (Core) / $149 (Extended)', coverage: 'Varies by tier', family: 'Add-on', openSource: false, rescans: 'Varies by tier' },
  { name: 'Incogni', price: '$96', coverage: 'Hundreds of brokers', family: 'From $192', openSource: false, rescans: 'Ongoing' },
  { name: 'Privacy Bee', price: '$96', coverage: 'Varies by tier', family: 'Higher tiers', openSource: false, rescans: 'Ongoing' },
  { name: 'DeleteMe', price: '$129', coverage: '850+ sites', family: '$229 for 2, $329 for 4', openSource: false, rescans: 'Quarterly reports' },
  { name: 'Aura', price: '$144', coverage: 'Part of an identity-protection bundle', family: 'Family bundles', openSource: false, rescans: 'Ongoing' },
]

const firstHand = (c: Competitor) => /^https:\/\/\S+$/.test(c.source ?? '') && /^\d{4}-\d{2}-\d{2}$/.test(c.checkedAt ?? '')

/**
 * The comparison table: Sepia's own row (described by what it does, with the broker count from the data), then every
 * competitor whose figures were checked first-hand. Empty when none were, so no surface prints unchecked figures
 * about a named company.
 */
export function comparison(brokers: string, rows: readonly Competitor[] = COMPETITORS): Competitor[] {
  const checked = rows.filter(firstHand)
  if (!checked.length) return []
  const sepia: Competitor = {
    name: 'Sepia Privacy',
    price: `$${PLAN_NUMBERS.firstUsd}`,
    coverage: `Letters to ${brokers} companies; people-search opt-outs ${optOutsSoon() ? 'coming soon' : TESTING}`,
    family: `$${PLAN_NUMBERS.addedUsd} for each added person, up to ${MAX_PEOPLE} in total`,
    openSource: true,
    rescans: 'About every three months, sooner after a removal or a return; people-search sites only',
  }
  return [sepia, ...checked]
}
