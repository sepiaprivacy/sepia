// The playbook in the admin panel, through the real API and gate: what it shows, what the owner may change, and that every press is in the
// admin log. Who gets in is tested for every route in admin.test.ts. Needs DATABASE_URL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AdminActivity, AdminOverview, AdminPlaybook, AdminPlaybookCompany, AdminPlaybookTold } from '@sepia/contracts'
import { brokers } from '@sepia/broker-data'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const BOSS = 'boss@example.org'

describe.skipIf(!DATABASE_URL)('the playbook in the admin panel (Postgres)', () => {
  let h: Harness
  // Two of the register, with a mailbox each.
  const [one, two] = brokers.filter((b) => b.email && !b.excluded && b.domains.includes(b.email.split('@')[1]!)).slice(0, 2) as [(typeof brokers)[number], (typeof brokers)[number]]
  const key = `broker:${one.id}` as const
  const at = (k: string, more = '') => `/api/admin/playbook/${encodeURIComponent(k)}${more}`
  const domain = one.email!.split('@')[1]!
  const other = `privacy-desk@${domain}`
  const company = async (k: string = key) => (await h.call<AdminPlaybookCompany>('GET', at(k))).json
  const lines = async () => (await h.call<AdminActivity>('GET', '/api/admin/activity?kind=playbook_told,playbook_approved,playbook_declined')).json.rows.map((r) => (r.log === 'admin' ? [r.action, r.outcome, r.site, r.siteName, r.who, r.reason] : []))
  /** The lines a call added, newest first. */
  const logged = async (run: () => Promise<unknown>) => {
    const before = (await lines()).length
    await run()
    return (await lines()).slice(0, (await lines()).length - before)
  }
  const line = (action: string, outcome: string, k: string = key, name = one.name) => [action, outcome, k, name, BOSS, null]

  beforeAll(async () => {
    h = await setup('dev', { env: { ADMIN_EMAILS: BOSS, PLAYBOOK_LEARN: 'on' } })
    await h.deps.playbook.catalog([one, two].map((b) => ({ subject: `broker:${b.id}` as const, kind: 'contact_email' as const, value: { email: b.email! }, at: Date.now() - 1000 })))
    const page = `https://www.${domain}/privacy`
    const readOn = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    const r = await h.deps.playbook.research({ format: 1, facts: [
      { subject: key, kind: 'contact_email', value: { email: other }, page, readOn },
      { subject: key, kind: 'nuance', value: { about: 'form', text: 'The form is slow at night.' }, page, readOn },
      { subject: key, kind: 'human_check', value: { present: true }, page, readOn },
    ] })
    expect(r.refused).toEqual([])
    await h.signIn(BOSS)
  })
  afterAll(() => h?.close())

  it('shows every company, and what only the owner can settle', async () => {
    const d = (await h.call<AdminPlaybook>('GET', '/api/admin/playbook')).json
    expect([d.on, d.learning, d.waitingTotal]).toEqual([true, true, 2])
    expect(d.waiting.map((f) => [f.kind, f.name])).toEqual([['contact_email', one.name], ['nuance', one.name]])
    expect(d.companies.length).toBeGreaterThan(100)
    expect(d.companies.find((c) => c.subject === key)).toEqual({ subject: key, name: one.name, reach: true, outcomes: null, wantsForm: false, weak: null })
    expect((await h.call<AdminOverview>('GET', '/api/admin/overview')).json.playbook).toEqual({ waiting: 2 })
    expect((await h.call('GET', at('broker:nobody'))).status).toBe(404)
  })

  it('sums up how requests ended, and says which are weak', async () => {
    const q = h.deps.db.$client
    const end = (id: string, subject: string, channel: string, result: string, days: number | null) => q`insert into playbook_outcomes (id, subject, channel, law, letter, result, proven, days_to_answer, days_to_end, day) values (${id}, ${subject}, ${channel}, 'us-ca', 'request', ${result}, false, ${days}, ${days}, 0)`
    for (let i = 0; i < 5; i++) await end(`pbo_a${i}`, `broker:${two.id}`, 'email', i ? 'silent' : 'deleted', i ? null : 4)
    for (let i = 0; i < 3; i++) await end(`pbo_b${i}`, key, i ? 'email' : 'form', 'deleted', 6)
    const by = new Map((await h.call<AdminPlaybook>('GET', '/api/admin/playbook')).json.companies.map((c) => [c.subject as string, c]))
    expect(by.get(`broker:${two.id}`)).toMatchObject({ weak: 'poor', outcomes: { total: 5, by: 'email', results: { deleted: 1, silent: 4 } } })
    expect(by.get(key)).toMatchObject({ weak: null, outcomes: { total: 3, by: 'email', daysToAnswer: 6 } })
    expect((await company()).entry.outcomes.total).toBe(3)
    await q`delete from playbook_outcomes`
  })

  it('a new place for letters needs a second yes, and is written to from then on', async () => {
    const id = (await company()).entry.facts.find((f) => 'email' in f.value && f.value.email === other)!.id
    expect(await logged(async () => expect((await h.call('POST', at(key, '/decisions'), { id, decision: 'approve' })).json.error).toBe('confirm_needed'))).toEqual([line('playbook_approved', 'refused'), line('playbook_approved', 'asked')])
    expect((await h.deps.playbook.routes()).get(one.id)?.email).toBe(one.email!.toLowerCase())
    expect(await logged(async () => expect((await h.call('POST', at(key, '/decisions'), { id, decision: 'approve', confirm: true })).status).toBe(200))).toEqual([line('playbook_approved', 'done'), line('playbook_approved', 'asked')])
    expect((await h.deps.playbook.routes()).get(one.id)?.email).toBe(other)
    expect(await logged(async () => expect((await h.call('POST', at(key, '/facts'), { facts: [{ kind: 'contact_email', value: { email: one.email! } }] })).status).toBe(409))).toEqual([line('playbook_told', 'refused')])
    expect((await company()).history[0]).toMatchObject({ what: 'approved', who: BOSS })
  })

  it('takes what the gate takes, says why not for the rest, and logs no words', async () => {
    const facts = [{ kind: 'human_check', value: { present: false } }, { kind: 'form_address', value: { url: 'https://evil.example/form' } }, { kind: 'nuance', value: { about: 'other', text: 'Call 555-0142 and ask for Jane Quackenbush.' } }]
    const log = await logged(async () => {
      const r = await h.call<AdminPlaybookTold>('POST', at(key, '/facts'), { facts })
      expect(r.status).toBe(200)
      expect(r.json.refused.map((x) => x.index)).toEqual([1, 2])
      expect(r.json.company.entry.facts.filter((f) => f.kind === 'human_check').map((f) => [f.value, f.standing]).sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([[{ present: true }, 'retired'], [{ present: false }, 'trusted']])
    })
    expect(log).toEqual([line('playbook_told', 'done'), line('playbook_told', 'asked')])
    expect(await logged(() => h.call('POST', at(key, '/facts'), { facts: facts.slice(1) }))).toEqual([line('playbook_told', 'refused'), line('playbook_told', 'asked')])
    expect(await logged(async () => expect((await h.call('POST', at(key, '/facts'), { facts: [], who: 'x' })).status).toBe(400))).toEqual([line('playbook_told', 'refused')])
    expect(JSON.stringify(await company())).not.toMatch(/quackenbush/i)
  })

  it('a mailbox called dead gets no letters, although the register still has it', async () => {
    const mailbox = two.email!.toLowerCase()
    await h.call('POST', at(`broker:${two.id}`, '/facts'), { facts: [{ kind: 'dead_address', value: { address: mailbox } }] })
    expect((await h.deps.playbook.routes()).get(two.id)).toMatchObject({ email: null, emailDead: true })
  })

  it('decides nothing that belongs to another company, or is not there', async () => {
    const id = (await company()).entry.facts.find((f) => f.kind === 'nuance')!.id
    const other = `broker:${two.id}`
    for (const x of [id, 'pba_nothing', 'pbr_nothing']) expect(await logged(async () => expect((await h.call('POST', at(other, '/decisions'), { id: x, decision: 'decline' })).status).toBe(409))).toEqual([line('playbook_declined', 'not_found', other, two.name), line('playbook_declined', 'asked', other, two.name)])
    expect((await company()).entry.facts.find((f) => f.id === id)!.standing).toBe('proposed')
    expect((await h.call('POST', at(key, '/decisions'), { id, decision: 'decline' })).status).toBe(200)
    expect((await company()).entry.facts.find((f) => f.id === id)!.standing).toBe('retired')
    expect((await h.call('POST', at('broker:nobody', '/decisions'), { id, decision: 'decline' })).status).toBe(404)
  })

  it('takes a way on trial into use, and stops it', async () => {
    const plan = { first: null, sayWhenStalled: 'all_brands', waitDays: 0 }
    await h.deps.db.$client`insert into playbook_approaches (id, subject, plan, status, reason, evidence, created_at) values ('pba_1', ${key}, ${JSON.stringify(plan)}::text::jsonb, 'trial', 'They have many brands and answer for one.', ${JSON.stringify(['pbo_1'])}::text::jsonb, ${Date.now()})`
    const act = async (decision: string) => (await h.call<AdminPlaybookCompany>('POST', at(key, '/decisions'), { id: 'pba_1', decision })).json.approaches.map((a) => [a.status, a.approved])
    expect((await h.call<AdminPlaybook>('GET', '/api/admin/playbook')).json.approaches).toMatchObject([{ id: 'pba_1', name: one.name, status: 'trial' }])
    expect(await act('approve')).toEqual([['in_use', true]])
    expect((await act('decline'))[0]![0]).toBe('declined')
  })

  it('with PLAYBOOK=off there is nothing, and nothing can be written', async () => {
    const off = await setup('dev', { env: { ADMIN_EMAILS: BOSS, PLAYBOOK: 'off' } })
    try {
      await off.signIn(BOSS)
      expect((await off.call('GET', '/api/admin/playbook')).json).toEqual({ on: false, learning: false, companies: [], waiting: [], waitingTotal: 0, approaches: [], forms: 0, old: [] })
      expect((await off.call('GET', at(key))).status).toBe(404)
      expect((await off.call('POST', at(key, '/facts'), { facts: [{ kind: 'human_check', value: { present: true } }] })).status).toBe(404)
      expect((await off.call<AdminOverview>('GET', '/api/admin/overview')).json.playbook).toEqual({ waiting: 0 })
    } finally {
      await off.close()
    }
  })
})
