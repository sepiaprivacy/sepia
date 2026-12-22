// Sepia Privacy's plans and what each includes: the one source for the pricing page, the paywall and docs/PRICING.md.
// To add a feature, add a row to FEATURES (mark it `soon` until it ships); every surface picks it up.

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
  highlight?: boolean
}

export const PLANS: PlanInfo[] = [
  { id: 'free', name: 'Free audit', price: '$0', priceNote: 'no card', tagline: 'See exactly where your data is sold.', people: 'You', cta: 'Run my free audit' },
  { id: 'sepia', name: 'Sepia Privacy', price: '$69/year', priceNote: 'or $8/month', tagline: 'Sepia removes it, then keeps it removed.', people: 'You', cta: 'Remove my data', highlight: true },
  { id: 'family', name: 'Sepia Family', price: '$149/year', priceNote: 'or $15/month', tagline: 'Everything in Sepia Privacy, for your household.', people: 'Up to 4 people', cta: 'Protect my family' },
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
  group: 'See it' | 'Remove it' | 'Keep it removed' | 'Proof and control'
  label: string
  plans: Record<PlanId, Cell>
  /** Not shipped yet: shown as "Coming soon". */
  soon?: boolean
}

const all = (v: Cell): Record<PlanId, Cell> => ({ free: v, sepia: v, family: v, self: v })
const paid = (v: Cell = true): Record<PlanId, Cell> => ({ free: false, sepia: v, family: v, self: v })

export const FEATURES: Feature[] = [
  { group: 'See it', label: 'Scan of the top people-search sites', plans: all(true) },
  { group: 'See it', label: 'Screenshots of every listing found', plans: all(true) },
  { group: 'See it', label: 'Report on the 600+ registered data brokers', plans: all(true) },
  { group: 'See it', label: 'Data breach check for your emails', plans: all(true), soon: true },

  { group: 'Remove it', label: 'Legal deletion letters to every registered broker', plans: paid() },
  { group: 'Remove it', label: 'People-search opt-outs, web forms and CAPTCHAs included', plans: paid() },
  { group: 'Remove it', label: 'Reads replies and answers every excuse', plans: paid() },
  { group: 'Remove it', label: 'Never sends your ID, ever', plans: all(true) },
  { group: 'Remove it', label: 'Private mailbox brokers write to, not your inbox', plans: { free: false, sepia: true, family: true, self: 'your own mailbox' } },

  { group: 'Keep it removed', label: 'Legal deadlines tracked, reminders and final notices', plans: paid() },
  { group: 'Keep it removed', label: 'Complaint packets for regulators when brokers refuse', plans: paid() },
  { group: 'Keep it removed', label: 'Monthly re-scan of people-search sites', plans: paid() },
  { group: 'Keep it removed', label: 'Re-removal when your data comes back', plans: paid() },

  { group: 'Proof and control', label: 'Every letter, reply and screenshot, in your dashboard', plans: paid() },
  { group: 'Proof and control', label: 'Live feed of what your agent did', plans: paid() },
  { group: 'Proof and control', label: 'Web app, on a phone or a computer', plans: all(true) },
  { group: 'Proof and control', label: 'iPhone and Android apps', plans: { free: true, sepia: true, family: true, self: false }, soon: true },
  { group: 'Proof and control', label: 'People covered', plans: { free: '1', sepia: '1', family: 'Up to 4', self: '1 per install' } },
]

export interface Competitor {
  name: string
  /** Cheapest plan that removes data, per person per year. */
  price: string
  coverage: string
  family: string
  openSource: boolean
  rescans: string
}

/**
 * Reported by independent reviews in December 2026 (Gizmodo, Cyberpresso, offlist.me, Paperweight, TechRadar,
 * CrabClear). Prices and coverage change: check each vendor's own page before publishing.
 */
export const COMPETITORS: Competitor[] = [
  { name: 'Sepia Privacy', price: '$69', coverage: '700+ data brokers + people-search sites', family: '$149 for 4', openSource: true, rescans: 'Monthly' },
  { name: 'EasyOptOuts', price: '$20', coverage: '~200 people-search sites', family: 'No family plan', openSource: false, rescans: '3 times a year' },
  { name: 'Optery', price: '$39 (Core) / $149 (Extended)', coverage: 'Varies by tier', family: 'Add-on', openSource: false, rescans: 'Varies by tier' },
  { name: 'Incogni', price: '$96', coverage: 'Hundreds of brokers', family: 'From $192', openSource: false, rescans: 'Ongoing' },
  { name: 'Privacy Bee', price: '$96', coverage: 'Varies by tier', family: 'Higher tiers', openSource: false, rescans: 'Ongoing' },
  { name: 'DeleteMe', price: '$129', coverage: '850+ sites', family: '$229 for 2, $329 for 4', openSource: false, rescans: 'Quarterly reports' },
  { name: 'Aura', price: '$144', coverage: 'Part of an identity-protection bundle', family: 'Family bundles', openSource: false, rescans: 'Ongoing' },
]
