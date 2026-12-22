import { appliesTo, brokers as registry, isLetterBroker, type BrokerRecord } from '@sepia/broker-data'
import type { Broker, JurisdictionId } from '@sepia/core'

/** The brokers an agent works through. Defaults to the official registries in @sepia/broker-data. */
export interface BrokerDirectory {
  get(id: string): Broker | undefined
  /**
   * Brokers a first letter can be emailed to for a resident of `jurisdiction`, in the fixed order letters go out.
   * Leaves out brokers that only serve other places and first-party platforms (the person's own accounts).
   */
  emailable(jurisdiction: JurisdictionId): readonly Broker[]
  /** Where a broker stands in the order letters go out: lower is sooner. Unknown brokers go last. */
  rank(id: string): number
}

/**
 * The order letters go out, biggest first: people-search sites (they show a home address to anyone who looks), then
 * the brokers with the most delete requests on record, then by id so the order is stable.
 */
export function letterOrder(a: BrokerRecord, b: BrokerRecord): number {
  const pa = a.kind === 'people_search' ? 0 : 1
  const pb = b.kind === 'people_search' ? 0 : 1
  const va = a.stats?.deleteRequests ?? 0
  const vb = b.stats?.deleteRequests ?? 0
  return pa - pb || vb - va || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export function createBrokerDirectory(list: readonly BrokerRecord[] = registry): BrokerDirectory {
  const byId = new Map(list.map((b) => [b.id, b]))
  const ordered = [...list].sort(letterOrder)
  const rank = new Map(ordered.map((b, i) => [b.id, i]))
  const emailable = ordered.filter((b) => !!b.email && isLetterBroker(b))
  return {
    get: (id) => byId.get(id),
    emailable: (jurisdiction) => emailable.filter((b) => appliesTo(b, jurisdiction)),
    rank: (id) => rank.get(id) ?? Number.MAX_SAFE_INTEGER,
  }
}

/**
 * The same directory with the sender domains the operator approved added to each broker's own. An approved domain
 * counts as the broker's for mail and for links, for every customer.
 */
export function withApprovedDomains(dir: BrokerDirectory, approved: ReadonlyMap<string, readonly string[]>): BrokerDirectory {
  if (!approved.size) return dir
  const widen = <B extends Broker>(b: B): B => {
    const extra = approved.get(b.id)
    return extra?.length ? { ...b, domains: [...new Set([...b.domains, ...extra])] } : b
  }
  return {
    get: (id) => {
      const b = dir.get(id)
      return b && widen(b)
    },
    emailable: (jurisdiction) => dir.emailable(jurisdiction).map(widen),
    rank: dir.rank,
  }
}
