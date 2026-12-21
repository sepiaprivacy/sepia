import { brokers as registry, type BrokerRecord } from '@brokerhub/broker-data'
import type { Broker } from '@brokerhub/core'

/** The brokers an agent works through. Defaults to the official registries in @brokerhub/broker-data. */
export interface BrokerDirectory {
  get(id: string): Broker | undefined
  /** Brokers a first letter can be emailed to, in the fixed order letters go out. */
  emailable(): readonly Broker[]
  /** How many brokers have no email address (reachable only through a web form). */
  formOnlyCount(): number
}

/** Highest delete-request volume first (the brokers most people need to reach), then by id so the order is stable. */
export function letterOrder(a: BrokerRecord, b: BrokerRecord): number {
  const va = a.stats?.deleteRequests ?? 0
  const vb = b.stats?.deleteRequests ?? 0
  return vb - va || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export function createBrokerDirectory(list: readonly BrokerRecord[] = registry): BrokerDirectory {
  const byId = new Map(list.map((b) => [b.id, b]))
  const emailable = list.filter((b) => !!b.email).sort(letterOrder)
  const formOnly = list.filter((b) => !b.email).length
  return {
    get: (id) => byId.get(id),
    emailable: () => emailable,
    formOnlyCount: () => formOnly,
  }
}
