// The playbook in the admin panel (docs/admin.md "Playbook"): how what the owner types is understood, and what the pages say.

import { describe, expect, it, vi } from 'vitest'
import { waitsForOwner, type PlaybookFact, type PlaybookGlance } from '@sepia/contracts'
import { SCENES } from '../src/admin/client'
import { mockAdmin } from '../src/admin/mock'
import { approachSaid, askedOnes, companySaid, endedBy, endedSaid, factSays, findCompanies, fromWhere, glanceSaid, historyLines, oldCopy, playbookSaid, reachSaid, seenOnce, waitingHere, waitSays, watchSaid, weakOnes } from '../src/admin/playbook-say'
import { replaces, understand } from '../src/admin/playbook-words'
import { actionLine, read } from '../src/admin/timeline'

vi.mock('../src/api/http', () => ({ ask: async () => undefined }))
vi.mock('../src/lib/config', () => ({ config: { mock: false } }))

const got = (text: string) => understand(text).map(({ kind, value }) => [kind, value])

describe('what the owner types', () => {
  it.each<[string, string, object]>([
    ['It wants its form.', 'preferred_channel', { channel: 'form' }],
    ['They only accept requests by email', 'preferred_channel', { channel: 'email' }],
    ['privacy@acme.example no longer works.', 'dead_address', { address: 'privacy@acme.example' }],
    ["Mail to old@acme.example bounces", 'dead_address', { address: 'old@acme.example' }],
    ['Write to Desk@Acme.example.', 'contact_email', { email: 'desk@acme.example' }],
    ['The form is at https://www.acme.example/opt-out.', 'form_address', { url: 'https://www.acme.example/opt-out' }],
    ['The form is now at acme.example/choices', 'form_address', { url: 'https://acme.example/choices' }],
    ['https://acme.example/old is gone', 'dead_address', { address: 'https://acme.example/old' }],
    ['Its privacy policy is at https://acme.example/privacy', 'privacy_page', { url: 'https://acme.example/privacy' }],
    ['Its links lead to mail.acme.example', 'confirmation_domain', { domain: 'mail.acme.example' }],
    ['There is a captcha', 'human_check', { present: true }],
    ['No human check there', 'human_check', { present: false }],
    ['It needs no account', 'account_needed', { needed: false }],
    ['It asks for an ID', 'identity_demanded', { demanded: true }],
    ["They don't ask for a passport", 'identity_demanded', { demanded: false }],
    ['It takes 45 days', 'usual_days', { step: 'delete', days: 45 }],
    ['It answers within 10 business days', 'usual_days', { step: 'acknowledge', days: 14 }],
    ['The form asks for the date of birth', 'field', { field: 'birth_date', required: true }],
    ['The phone number is optional, but it asks', 'nuance', { about: 'other', text: 'The phone number is optional, but it asks' }],
    ['It confirms by phone', 'confirmation', { by: 'phone' }],
    ['OneTrust runs the form', 'form_provider', { provider: 'onetrust' }],
    ['The form does not work', 'channel', { channel: 'form', works: false }],
    ['It does not answer letters', 'channel', { channel: 'email', works: false }],
  ])('%s', (text, kind, value) => expect(got(text)).toEqual([[kind, value]]))

  it('keeps as a note what a rule could only get wrong', () => {
    for (const text of ['Do not write to desk@acme.example', 'Not https://acme.example/form but the other one', 'It sometimes wants an ID', 'It wants an ID after a reminder', 'Replies come late in summer', 'Use a@acme.example, not b@acme.example', 'The form is slow'])
      expect(got(text), text).toEqual([['nuance', expect.objectContaining({ text })]])
  })
  it('reads several sentences, several fields, and says a thing once', () => {
    expect(got('It wants its form. The form asks for the city and the state.\nIt wants its form.')).toEqual([['preferred_channel', { channel: 'form' }], ['field', { field: 'city', required: true }], ['field', { field: 'state', required: true }]])
    expect(got('  ')).toEqual([])
  })
  it('shows what it takes the place of', () => {
    const f = (kind: string, value: object, standing = 'trusted') => ({ kind, value, standing }) as unknown as PlaybookFact
    const facts = [f('contact_email', { email: 'a@acme.example' }), f('contact_email', { email: 'b@acme.example' }, 'retired'), f('human_check', { present: true }), f('field', { field: 'city', required: true }), f('form_address', { url: 'https://acme.example/x' })]
    expect(replaces({ kind: 'contact_email', value: { email: 'c@acme.example' } }, facts)).toEqual([facts[0]])
    expect(replaces({ kind: 'human_check', value: { present: false } }, facts)).toEqual([facts[2]])
    expect(replaces({ kind: 'human_check', value: { present: true } }, facts)).toEqual([])
    expect(replaces({ kind: 'field', value: { field: 'state', required: true } }, facts)).toEqual([])
  })
})

describe('what the pages say', () => {
  const tally = (results: object, total: number, days: number | null = null) => ({ total, results, proven: 0, daysToAnswer: days, daysToEnd: days })
  const glance = (results: object, total: number, more: Partial<PlaybookGlance> = {}): PlaybookGlance => ({ subject: 'broker:x', name: 'X', reach: true, outcomes: { ...tally(results, total, 6), by: 'email' }, wantsForm: false, weak: null, ...more })

  it('one company in a line', () => {
    expect(glanceSaid(glance({ deleted: 8, refused: 2 }, 10, { wantsForm: true }))).toBe('Answers by email in about 6 days. Deleted 8 of 10 and refused 2. Wants its form for the rest.')
    expect(glanceSaid(glance({ silent: 4 }, 4))).toBe('Has never answered. Deleted none of 4 and never answered 4.')
    expect(glanceSaid(glance({ bounced: 3 }, 3))).toBe('Does not get our letters. All 3 letters came back.')
    expect(glanceSaid(glance({ deleted: 2 }, 2, { subject: 'ps:x' }))).toBe('Takes a listing down in about 6 days. Took down all 2.')
    expect(glanceSaid(glance({}, 0, { outcomes: null, reach: false }))).toBe('We do not know how to reach it.')
  })
  it('a single request without a count', () => {
    for (const k of ['deleted', 'no_record', 'opted_out', 'refused', 'silent', 'bounced', 'not_a_broker', 'stuck']) expect(endedSaid(tally({ [k]: 1 }, 1))).toMatch(/^[A-Z][^0-9]*\.$/)
  })
  it('opens with what waits, and else with what is known', async () => {
    const [fresh, waits, busy] = await Promise.all(SCENES.map((s) => mockAdmin(s).playbook()))
    expect(playbookSaid(fresh!)).toEqual({ lead: 'We know how to reach 17 companies.'.replace('17', String(fresh!.companies.filter((c) => c.reach).length)), more: expect.stringContaining('No request has ended yet') })
    expect(playbookSaid(waits!).lead).toBe(`${waits!.waitingTotal} things wait for your word.`)
    expect(playbookSaid(busy!).lead).toMatch(/^We know how to reach \d+ companies\.$/)
    expect(playbookSaid({ ...fresh!, on: false }).lead).toBe('The playbook is off.')
    expect(playbookSaid({ ...fresh!, learning: false }).more).toContain('PLAYBOOK_LEARN')
    expect(weakOnes(waits!).map((c) => c.weak)).toEqual(['no_way', 'doubt', 'poor'])
    expect(askedOnes(waits!).some((c) => c.weak)).toBe(false)
    expect(findCompanies(busy!, 'data f').map((c) => c.name)).toEqual(['Data Foundry'])
    expect(oldCopy(waits!)).toContain('playbook import')
  })
  it('one company: the ways in, what to watch for, how it went', async () => {
    const c = await mockAdmin('trouble').company('broker:data-foundry')
    expect(companySaid(c)).toEqual({ lead: 'Data Foundry answers by email in about 6 days.', more: 'Deleted 8 of 10, refused 1 and never answered 1. Wants its form for the rest.' })
    expect(reachSaid(c)[0]!.text).toBe('Letters go to privacy@data-foundry.example.')
    expect(watchSaid(c)).toContain('It asks for a phone number, which Sepia gives nobody.')
    expect(endedBy(c)).toContain('After the final notice, it never answered the one request.')
    // One case's word is told apart from what counts, and from what waits.
    expect(seenOnce(c).map((f) => f.kind)).toEqual(['human_check'])
    expect(waitingHere(c).map((f) => f.kind)).toEqual(['nuance'])
    expect(watchSaid(c).join()).not.toMatch(/human check/)
    const dead = await mockAdmin('trouble').company('broker:contact-quarry')
    expect(reachSaid(dead).map((w) => w.text)).toEqual(['Letters to privacy@contact-quarry.example came back or lead nowhere, so none go there.'])
  })
  it('asks once more before letters go somewhere else, and only then', async () => {
    const { waiting } = await mockAdmin('trouble').playbook()
    for (const f of waiting) expect(waitSays(f, f.name).sure === null).toBe(f.kind !== 'contact_email')
    expect(waiting.every(waitsForOwner)).toBe(true)
  })
  it('has words for every fact, source and way in the made-up data, without a word of the code', async () => {
    for (const scene of SCENES) {
      const m = mockAdmin(scene)
      const d = await m.playbook()
      for (const c of await Promise.all(d.companies.slice(0, 40).map((g) => m.company(g.subject)))) {
        const said = [...c.entry.facts.flatMap((f) => [factSays(f), fromWhere(f)]), ...c.approaches.flatMap((a) => Object.values(approachSaid(a))), ...historyLines(c).map((l) => read(l.say)), ...endedBy(c), ...watchSaid(c)]
        for (const s of said) expect(s).toMatch(/^[^_]+[.”]$/)
        expect(said.join()).not.toMatch(/undefined|null|\[object/)
      }
    }
  })
  it('puts what came in together in one line, and calls whoever looks at it "You"', async () => {
    const m = mockAdmin('trouble')
    const c = await m.company('broker:list-supply-co')
    expect(historyLines(c).map((l) => read(l.say))).toEqual(['3 facts came from what is public.'])
    const { company } = await m.tell('broker:list-supply-co', { facts: [{ kind: 'human_check', value: { present: true } }] })
    expect(read(historyLines(company, 'staff@example.com')[0]!.say)).toBe('You added: “Its form asks for a human check.”')
    expect(read(historyLines(company, 'other@example.com')[0]!.say)).toMatch(/^staff@example.com added/)
    const [done] = (await m.activity({ kind: 'playbook_told' })).rows
    expect(read(actionLine(done as never, (k) => k, 'staff@example.com').say)).toBe('You wrote something down about List Supply Co.')
  })
})
