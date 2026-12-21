import data from '../data/brokers.json' with { type: 'json' }
import type { BrokerRecord } from './registry.ts'

export type { BrokerRecord } from './registry.ts'
export const brokers: BrokerRecord[] = data.brokers as BrokerRecord[]
export const syncedAt: string = data.syncedAt
