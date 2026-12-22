import data from '../data/brokers.json' with { type: 'json' }
import registryData from '../data/registry.json' with { type: 'json' }
import type { BrokerRecord } from './registry.ts'
import type { Coverage } from './vendor.ts'

export type { BrokerRecord } from './registry.ts'
export type { Coverage } from './vendor.ts'
export { appliesTo, isLetterBroker, lettersFor, reachable } from './vendor.ts'

/** Every company we know a privacy address or page for: brokers, people-search sites, platforms, phone companies. */
export const allBrokers: BrokerRecord[] = data.brokers as BrokerRecord[]

/**
 * The data brokers and people-search sites requests can point at. Leaves out platforms and phone companies (the
 * person's own accounts), work-contact lists (opt-in) and companies covering only places we have no law for. Some
 * are restricted to one jurisdiction (`only`): pick a customer's brokers with `lettersFor`, not this whole list.
 */
export const brokers: BrokerRecord[] = allBrokers.filter((b) => b.kind !== 'platform' && b.kind !== 'telecom' && !b.business && b.only?.length !== 0)

/** Platforms and phone companies, for a later "delete my old accounts" feature. Never written to automatically. */
export const firstParty: BrokerRecord[] = allBrokers.filter((b) => b.kind === 'platform' || b.kind === 'telecom')

/** The official registry rows alone (California, plus Oregon and Texas exports when present), with their filed stats. */
export const registry: BrokerRecord[] = registryData.brokers as BrokerRecord[]

/** Counts over `allBrokers`: what we can write to, by kind and source. */
export const coverage: Coverage = data.coverage as Coverage

export const syncedAt: string = data.syncedAt
