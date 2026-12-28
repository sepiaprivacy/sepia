// The playbook as the API runs it: the switches, and the real catalog through the gate.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PlaybookFile, playbookText } from '@sepia/contracts'
import { catalogFacts, playbookCompany, relatedSubject, researchedFile } from '@sepia/broker-data/playbook'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { playbookEnv } from '../src/env.ts'
import { syncPlaybook } from '../src/playbook.ts'
import { DATABASE_URL, setup } from './helpers.ts'

describe('playbookEnv', () => {
  it('reads by default, learns by default only on the hosted service, and refuses a typo', () => {
    expect(playbookEnv({}, 'cloud')).toEqual({ on: true, learn: true })
    expect(playbookEnv({}, 'self')).toEqual({ on: true, learn: false })
    expect(playbookEnv({ PLAYBOOK_LEARN: 'on' }, 'self')).toEqual({ on: true, learn: true })
    expect(playbookEnv({ PLAYBOOK: 'off', PLAYBOOK_LEARN: 'on' }, 'cloud')).toEqual({ on: false, learn: false })
    expect(() => playbookEnv({ PLAYBOOK_LEARN: 'yes' }, 'cloud')).toThrow(/PLAYBOOK_LEARN must be on or off/)
  })
})

it('the researched facts in the repository have the documented form and name companies we know', () => {
  for (const f of PlaybookFile.parse(researchedFile).facts) expect(playbookCompany(f.subject), f.subject).toBeDefined()
})

describe.skipIf(!DATABASE_URL)('the catalog in the playbook (Postgres)', () => {
  let h: Awaited<ReturnType<typeof setup>>
  beforeAll(async () => {
    h = await setup('dev')
  })
  afterAll(() => h.close())

  it('is taken over once, except addresses that cannot be kept, and says the same as the catalog', async () => {
    const first = await syncPlaybook(h.deps)
    const all = catalogFacts().length
    expect(first.catalogAdded! + first.catalogRefused!).toBe(all)
    expect(first.catalogRefused!, 'most of the catalog passes the gate').toBeLessThan(all * 0.05)
    expect(await syncPlaybook(h.deps)).toMatchObject({ catalogAdded: 0, catalogLeft: 0, moved: 0 })
    const refused = (await h.deps.playbook.catalog(catalogFacts())).refused
    expect(refused.filter((r) => r.kind !== 'privacy_page')).toEqual([])
    const site = peopleSearchSites.find((s) => s.id === 'spokeo')!
    const entry = (await h.deps.playbook.read('ps:spokeo'))!
    expect(entry.facts.map((f) => [f.kind, f.standing])).toEqual(expect.arrayContaining([['form_address', 'trusted'], ['confirmation', 'trusted']]))
    expect(playbookText(entry)).toContain(`Form: ${site.optOutUrl}`)
    expect(relatedSubject('ps:spokeo')).toMatch(/^broker:/)
    expect(relatedSubject(relatedSubject('ps:spokeo')!)).toBe('ps:spokeo')
  }, 60_000)
})
