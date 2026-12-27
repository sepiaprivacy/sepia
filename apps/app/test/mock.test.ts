// The demo runs on fixtures, and its numbers have to add up the way the server's do.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AUDIT_SITES } from '../src/data/fieldSites'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-sharing', () => ({}))
vi.mock('../src/lib/storage', () => ({ kv: { get: async () => null, set: async () => {}, remove: async () => {} } }))
vi.mock('../src/lib/files', () => ({ deliverText: async () => ({}) }))

type MockApi = typeof import('../src/api/mock').mockApi
let api: MockApi

beforeAll(async () => {
  vi.stubEnv('EXPO_PUBLIC_API_MOCK', '1')
  vi.stubEnv('EXPO_PUBLIC_MOCK_START', 'dashboard')
  const mock = await import('../src/api/mock')
  api = mock.mockApi
})

describe('the demo dashboard', () => {
  it('a request waits on the person exactly when an open card is about it', async () => {
    const d = await api.dashboard()
    const asked = d.tasks.flatMap((t) => (t.ref ? [t.ref] : [])).sort()
    expect(d.requests.filter((r) => r.group === 'needs_you').map((r) => r.ref).sort()).toEqual(asked)
    expect(d.totals.needsYou).toBe(asked.length)
    // The complaint card is about a packet; the refused request in it is with the stuck ones, as on the server.
    expect(d.tasks.find((t) => t.kind === 'complaint')?.ref).toBeNull()
    expect(d.requests.find((r) => r.state === 'complaint_ready')).toMatchObject({ group: 'stuck', standing: 'escalated' })
  })

  it("the family line counts the same open cards as the dashboard's badge", async () => {
    const [d, h] = [await api.dashboard(), await api.household()]
    expect(h!.members.find((m) => m.isMe)!.totals!.needsYou).toBe(d.tasks.length)
  })

  it('a listing that is gone is counted as gone and not as found', async () => {
    const r = await api.peopleSearch()
    const gone = r.sites.filter((s) => s.listings.some((l) => l.status === 'removed'))
    expect(gone.map((s) => s.status)).toEqual(['not_found'])
    expect(r.totals.removed).toBe(1)
    expect(r.totals.notFound).toBe(r.sites.filter((s) => s.status === 'not_found').length - 1)
  })

  it('every searched site has an outcome and the searches behind it, and the counts add up', async () => {
    const r = await api.peopleSearch()
    const searched = r.sites.filter((s) => s.outcome)
    expect(searched).toHaveLength(r.scan!.sitesTotal)
    for (const s of searched) expect(s.attempts!.at(-1)!.outcome, s.siteId).toBe(s.outcome)
    const t = r.totals
    expect(t.answered! + t.humanCheck! + t.turnedAway! + t.couldNotRead!).toBe(searched.length)
    expect([t.humanCheck, t.turnedAway]).toEqual([1, 1])
    for (const s of r.sites.filter((x) => x.status === 'error')) expect(['captcha_failed', 'blocked', 'failed']).toContain(s.outcome)
  })

  it('the audit lists as many sites as it says it searched', async () => {
    const r = await api.peopleSearch()
    expect(r.sites.filter((s) => s.status !== 'skipped' && (s.searchedAt || s.status === 'pending' || s.listings.length))).toHaveLength(r.scan!.sitesTotal)
    expect(r.scan!.sitesTotal).toBe(AUDIT_SITES.length)
  })

  it('"I filed it" closes the request in the packet', async () => {
    const before = await api.dashboard()
    const card = before.tasks.find((t) => t.kind === 'complaint')!
    const ref = before.requests.find((r) => r.state === 'complaint_ready')!.ref
    await api.resolveTask(card.id, 'I filed it')
    expect((await api.dashboard()).requests.find((r) => r.ref === ref)).toMatchObject({ state: 'complaint_filed', group: 'closed' })
  })
})
