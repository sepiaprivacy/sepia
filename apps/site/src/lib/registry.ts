// Headline numbers from California's data broker registry (packages/broker-data/data/registry.json), computed at build
// time so the site always matches the data the product sends letters from. Brokers report each year how many deletion
// requests they received, how many they denied, and the median days they took to answer.

import { allBrokers, coverage as counts, lettersFor, registry as listed, syncedAt } from '@sepia/broker-data'

const n = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const rows = listed.map((b) => ({
  name: b.name,
  requests: n(b.stats?.deleteRequests),
  denied: n(b.stats?.deleteDenied),
  medianDays: n(b.stats?.deleteMedianDays),
}))

const reporting = rows.filter((r) => r.requests > 0)

/** Brokers with at least this many requests count for "denial rate" rankings, so one refused letter is not 100%. */
const MIN_FOR_RATE = 1000
/** The CCPA's basic response window (Cal. Civ. Code § 1798.130; extendable once with notice). */
export const CCPA_DAYS = 45

export const registry = {
  syncedAt,
  syncedLabel: new Date(syncedAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
  brokers: rows.length,
  reporting: reporting.length,
  requests: rows.reduce((s, r) => s + r.requests, 0),
  denied: rows.reduce((s, r) => s + r.denied, 0),
  /** Brokers that denied more than half of the deletion requests they received. */
  deniedMostly: reporting.filter((r) => r.denied > r.requests / 2).length,
  /** Brokers whose median answer took longer than the basic 45 days. */
  slowerThanLaw: reporting.filter((r) => r.medianDays > CCPA_DAYS).length,
  /** Most denials, by count. */
  topDeniers: [...reporting].sort((a, b) => b.denied - a.denied).slice(0, 6),
  /** Highest denial rate among brokers with real volume. */
  worstRates: reporting
    .filter((r) => r.requests >= MIN_FOR_RATE)
    .map((r) => ({ ...r, rate: r.denied / r.requests }))
    .sort((a, b) => b.rate - a.rate || b.requests - a.requests)
    .slice(0, 5),
  slowest: [...reporting].sort((a, b) => b.medianDays - a.medianDays)[0]!,
}

/** "700+": rounded down to the hundred (to the fifty below 1,000), so the copy never claims more than we write to. */
const atLeast = (x: number) => `${(Math.floor(x / (x >= 1000 ? 100 : 50)) * (x >= 1000 ? 100 : 50)).toLocaleString('en-US')}+`

/** The companies a US (California) resident's requests go to, split by how Sepia reaches them. */
const usList = lettersFor(allBrokers, 'us-ca')
const byEmail = usList.filter((b) => b.email).length

/**
 * Every company on Sepia's list, not only California's registry: the registries plus the f-ck_data_brokers dataset.
 * `us` is what a US resident's agent has on its list (some brokers hold data on EU or UK residents only); copy uses it.
 * `email` of those get a letter; the other `formOnly` take requests only through a web form.
 */
export const coverage = {
  total: counts.total,
  us: counts.us,
  byKind: counts.byKind,
  label: atLeast(counts.us),
  email: byEmail,
  emailLabel: atLeast(byEmail),
  formOnly: usList.length - byEmail,
}

/** One decimal, rounded down, so 99.97% never reads as 100%. */
export const pct = (x: number) => `${Math.floor(x * 1000) / 10}%`
