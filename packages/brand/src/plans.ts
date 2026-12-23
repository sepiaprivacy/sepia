// Sepia Privacy's plans and what each includes: the one source for the pricing page, the paywall and docs/PRICING.md.
//
// The honesty rule: a row says only what the code does today. A row for something not built is marked `soon`. A row
// for something built but not yet proven on real sites says "in testing" in its cells. To add a feature, add a row
// marked `soon` and take the flag off in the commit that ships it; every surface picks it up.
//
// Numbers that come from data (how many brokers, how many people-search sites the audit reads) are never typed here:
// the site and the app compute them from packages/broker-data and say them next to these rows.

export type PlanId = 'free' | 'sepia' | 'family' | 'self'

export interface PlanInfo {
  id: PlanId
  name: string
  price: string
  /** Shown under the price, e.g. "or $8/month". */
  priceNote: string
  tagline: string
  people: string
  cta: string
  /** Drawn with more weight: the plan that includes removal for one person. */
  highlight?: boolean
}

/** The badge on the highlighted plan. A fact about the plan, never a popularity claim. */
export const HIGHLIGHT_LABEL = 'Removal included'

export const PLANS: PlanInfo[] = [
  { id: 'free', name: 'Free audit', price: '$0', priceNote: 'no card', tagline: 'Search the people-search sites plain code can search for listings about you.', people: 'You', cta: 'Run my free audit' },
  { id: 'sepia', name: 'Sepia Privacy', price: '$69/year', priceNote: 'or $8/month', tagline: 'Sepia writes to the brokers on its list and follows up on each request.', people: 'You', cta: 'Start removal', highlight: true },
  { id: 'family', name: 'Sepia Family', price: '$149/year', priceNote: 'or $15/month', tagline: 'Everything in Sepia Privacy, for your household.', people: 'Up to 4 people', cta: 'Cover my family' },
  { id: 'self', name: 'Self-hosted', price: 'Free', priceNote: 'open source', tagline: 'Run the whole thing yourself. Your machine, your keys.', people: 'You', cta: 'Get the code' },
]

/**
 * How fast the first letters and web forms go out, by how the plan is paid (docs/billing.md, "Pacing"). A monthly plan
 * works at a slower pace, so anyone choosing it is told before they pay. These mirror the agent's defaults
 * (packages/agent/src/config.ts); apps/api/test/pace-copy.test.ts fails if the two drift apart.
 */
export const PACE = { yearly: { lettersPerDay: 20, formsPerDay: 5 }, monthly: { lettersPerDay: 3, formsPerDay: 1 } } as const
export const PACE_NOTE = `A yearly plan sends ${PACE.yearly.lettersPerDay} first letters a day and reaches every broker in about five weeks. A monthly plan sends ${PACE.monthly.lettersPerDay} a day, biggest brokers first, and reaches them all in about eight months.`

/** true = included, false = not included, string = included with a note. */
export type Cell = boolean | string

export interface Feature {
  group: 'See it' | 'Remove it' | 'Follow through' | 'Proof and control'
  label: string
  plans: Record<PlanId, Cell>
  /** Not shipped yet: shown as "Coming soon". */
  soon?: boolean
}

/** Built and running, but not proven on enough real sites to promise a result. */
export const TESTING = 'in testing'

const all = (v: Cell): Record<PlanId, Cell> => ({ free: v, sepia: v, family: v, self: v })
const paid = (v: Cell = true): Record<PlanId, Cell> => ({ free: false, sepia: v, family: v, self: v })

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
  { group: 'Remove it', label: 'A private Sepia mailbox for broker replies', plans: { free: false, sepia: true, family: true, self: 'your own mailbox' } },
  { group: 'Remove it', label: 'Web forms for brokers that take no email', plans: paid(TESTING) },
  // On the hosted service PEOPLE_SEARCH_MODE defaults to `approve`: the person confirms a listing, then Sepia submits
  // the site's opt-out. Run yourself, the default is dry_run until you change it (docs/self-host.md).
  { group: 'Remove it', label: 'People-search opt-outs, after you confirm a listing is you', plans: paid(TESTING) },

  { group: 'Follow through', label: 'Deadlines tracked, with a reminder and a final notice, where a privacy law sets one', plans: paid() },
  { group: 'Follow through', label: 'Monthly re-check of people-search sites', plans: paid() },
  { group: 'Follow through', label: 'A listing that comes back after an opt-out is opened again', plans: paid(TESTING) },
  // One packet per regulator: dated letters, delivery records, replies, the regulator's filing link
  // (apps/api/src/complaints.ts). Sepia never files: the customer does.
  { group: 'Follow through', label: 'Complaint packet for the regulator, ready for you to file', plans: paid() },

  { group: 'Proof and control', label: 'Every letter and reply in your dashboard', plans: paid() },
  { group: 'Proof and control', label: 'A log of what your agent did', plans: paid() },
  { group: 'Proof and control', label: 'Pause, data export and account deletion', plans: all(true) },
  { group: 'Proof and control', label: 'Web app', plans: all(true) },
  { group: 'Proof and control', label: 'iPhone and Android apps', plans: { free: true, sepia: true, family: true, self: false }, soon: true },
  { group: 'Proof and control', label: 'People covered', plans: { free: '1', sepia: '1', family: 'Up to 4', self: '1 per install' } },
]

/** Is the row matching this label still marked `soon`? Copy elsewhere asks the table instead of repeating its state. */
export const isSoon = (label: RegExp): boolean => FEATURES.some((f) => f.soon === true && label.test(f.label))
/** Is the complaint packet still marked as not built? (It is built: see the row above.) */
export const packetSoon = (): boolean => isSoon(/complaint packet/i)
/** Are people-search opt-outs still marked as not sent on the hosted service? (They are sent: see the row above.) */
export const optOutsSoon = (): boolean => isSoon(/^People-search opt-outs/)
/** The store apps are not out yet. */
export const phoneAppsSoon = (): boolean => isSoon(/iPhone and Android/i)

/** What Sepia cannot do yet, said plainly wherever the plans are sold. Each line is checked against the code. */
export const LIMITS: string[] = [
  'It cannot promise that a broker deletes you. Brokers can refuse, ignore a letter or collect your data again.',
  'It cannot promise to get through a site’s human check (CAPTCHA). When a check stops a form, the attempt is recorded and tried again later.',
  'It does not file regulator complaints. You file them yourself.',
  'It does not ask a broker again once that broker has answered. Only people-search sites are re-checked each month.',
  'It works within a limit on AI use per person. If your account reaches it, reading replies, web forms and scans wait until there is room. Letters and deadlines continue, and your activity log says so.',
  optOutsSoon()
    ? 'It does not send people-search opt-outs yet. It finds the listings and shows them to you. It will not be able to finish an opt-out that needs a phone call, a text message or an account on the site.'
    : 'It cannot finish an opt-out that needs a phone call, a text message or an account on the site.',
]
// A limit that goes away with its row: listed only while the row is still `soon`.
if (phoneAppsSoon()) LIMITS.push('There are no iPhone or Android apps yet. The web app works in a phone browser.')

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
  const single = PLANS.find((p) => p.id === 'sepia')!
  const family = PLANS.find((p) => p.id === 'family')!
  const sepia: Competitor = {
    name: 'Sepia Privacy',
    price: single.price.replace('/year', ''),
    coverage: `Letters to ${brokers} companies; people-search opt-outs ${optOutsSoon() ? 'coming soon' : TESTING}`,
    family: `${family.price.replace('/year', '')} for 4`,
    openSource: true,
    rescans: 'Monthly, people-search sites only',
  }
  return [sepia, ...checked]
}
