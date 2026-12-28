// The broker playbook in the API: making the store, and keeping what is public in it up to date (docs/playbook.md). The store
// and every check are in packages/db/src/playbook.ts.

import { createBrokerDirectory, withPlaybook } from '@sepia/agent'
import { catalogFacts, playbookCompany, researchedFile } from '@sepia/broker-data/playbook'
import type { BrokerRecord } from '@sepia/broker-data'
import { createCipher, createPlaybookStore, type Db, type PlaybookStore } from '@sepia/db'
import type { Broker } from '@sepia/core'
import type { Env } from './env.ts'
import { isReviewProfile } from './review-ids.ts'
import type { Deps } from './wiring.ts'

export const createPlaybook = (env: Pick<Env, 'playbook' | 'encryptionKey'>, db: Db): PlaybookStore =>
  createPlaybookStore(db, { cipher: createCipher(env.encryptionKey), company: playbookCompany, ...env.playbook, ignore: isReviewProfile })

/**
 * Bring in what the catalog and the repository's researched facts say today, then look at what only time changes. At the
 * start and once a day; on most days it writes nothing.
 */
export async function syncPlaybook(deps: Pick<Deps, 'env' | 'log' | 'playbook'>): Promise<Record<string, number>> {
  if (!deps.env.playbook.on) return {}
  const catalog = await deps.playbook.catalog(catalogFacts())
  const research = await deps.playbook.research(researchedFile)
  const moved = await deps.playbook.refresh()
  const counts = { catalogAdded: catalog.added, catalogLeft: catalog.left, catalogRefused: catalog.refused.length, researchAdded: research.added, researchRefused: research.refused.length, moved }
  deps.log.info('playbook brought up to date', counts)
  return counts
}

/** A broker as an agent sees it: with the addresses the playbook trusts. The register's own entry when it cannot be read. */
export async function knownBroker(deps: Pick<Deps, 'env' | 'log' | 'playbook'>, broker: Broker | undefined): Promise<Broker | undefined> {
  if (!broker || !deps.env.playbook.on) return broker
  try {
    return withPlaybook(createBrokerDirectory([broker as BrokerRecord]), await deps.playbook.routes()).get(broker.id) ?? broker
  } catch (err) {
    deps.log.error('the playbook could not be read', { err })
    return broker
  }
}
