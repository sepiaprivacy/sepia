// The first customer of a new install, from sign-up to the first letters and forms: an empty database, the catalog, and the facts that
// were read on public pages. The real routes, store, playbook and agent; the model is scripted, the browser is a stand-in, the person is
// invented. No network.

import { describe, expect, it } from 'vitest'
import { createAgentRunner, createBrokerDirectory } from '@sepia/agent'
import { call, calls, createFakeBrowser, say, scriptedModel } from '@sepia/agent/testing'
import { playbookCompany, researchedFile } from '@sepia/broker-data/playbook'
import type { LetterPreview, Me, PlaybookFile } from '@sepia/contracts'
import { cleanAddress } from '@sepia/core'
import { syncPlaybook } from '../src/playbook.ts'
import { BROKERS } from '../src/views.ts'
import { DATABASE_URL, setup } from './helpers.ts'

const DAY = 86_400_000
const REQUEST = /deletion and opt-out request/

describe.skipIf(!DATABASE_URL)('the first customer of a new install', () => {
  it('gets letters where a mailbox is known, and each researched company is asked through the form that was found', async () => {
    const h = await setup('dev', { env: { PLAYBOOK_LEARN: 'on' } })
    try {
      const { store, playbook } = h.deps
      await syncPlaybook(h.deps)
      await h.signIn('jordan@example.com')
      const me = (await h.call<Me>('GET', '/api/me')).json.user!.id
      await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca', city: 'Oakland', region: 'CA', country: 'US' })
      expect((await h.authorize<Me>('Jordan Lee')).json.customer?.onboardingStep).toBe('approve')
      const drafts = await store.listRequests(me)
      const byForm = drafts.filter((r) => r.channel === 'form')
      const facts = (researchedFile as PlaybookFile).facts
      const researched = [...new Set(facts.map((f) => f.subject.slice(7)))]
      // The research was about the companies that publish no mailbox: each of them has a draft for its form.
      expect(byForm.map((r) => r.brokerId)).toEqual(expect.arrayContaining(researched))
      expect(byForm.length).toBeGreaterThanOrEqual(39)

      const browser = createFakeBrowser(() => ({ outcome: 'submitted', submitPressed: true }))
      const model = scriptedModel()
      let now = Date.now()
      const runner = createAgentRunner({ store, mail: h.mail, browser, env: { AGENT_MODEL: 'cheap', LETTERS_PER_DAY: '3', FORMS_PER_DAY: '10' }, harness: model.harness, playbook, now: () => now })
      model.always((v) => {
        if (v.lastResults.length) return say('Done.')
        const due = [...(/Web forms to fill[^:]*: (.*)/.exec(v.prompt)?.[1] ?? '').matchAll(/req-[0-9a-f]+/g)].map((m): [string, Record<string, unknown>] => ['fill_form', { ref: m[0] }])
        return due.length ? calls(['send_letters', { count: 3 }], ...due) : call('send_letters', { count: 3 })
      })
      await runner.runTurn(me, { type: 'tick' })
      expect([browser.calls.length, h.mail.outbox.filter((m) => REQUEST.test(m.subject)).length], 'nothing before their word').toEqual([0, 0])

      const shown = (await h.call<LetterPreview>('GET', '/api/onboarding/letter-preview')).json
      expect(shown.first.map((b) => b.id)).toEqual(createBrokerDirectory().emailable('us-ca').slice(0, shown.perDay).map((b) => b.id))
      await h.call('POST', '/api/onboarding/approve')
      await runner.runTurn(me, { type: 'tick' })
      expect(h.mail.outbox.filter((m) => REQUEST.test(m.subject)).map((m) => m.to)).toEqual(shown.first.slice(0, 3).map((b) => BROKERS.get(b.id)!.email))
      expect(browser.calls).toHaveLength(10)
      for (let day = 0; day < 8 && (await store.listRequests(me)).some((r) => r.channel === 'form' && r.state === 'draft'); day++) {
        now += DAY
        await runner.runTurn(me, { type: 'tick' })
      }

      const [after, runs] = [await store.listRequests(me), await store.formAttempts(me)]
      for (const id of researched) {
        const r = after.find((x) => x.brokerId === id)!
        expect(r, id).toMatchObject({ channel: 'form', state: 'sent' })
        const tried = runs.filter((x) => x.ref === r.ref).map((x) => x.startUrl)
        const known = facts.filter((f) => f.subject === `broker:${id}` && f.kind === 'form_address').map((f) => cleanAddress((f.value as { url: string }).url, playbookCompany(f.subject)!, true)).flatMap((a) => (a.ok ? [a.url] : []))
        // Where no form was found, the page the register has is where the browser looks for one.
        expect([known.length ? known : [BROKERS.get(id)!.privacyUrl ?? BROKERS.get(id)!.website]], id).toContainEqual(tried)
      }
      // A mailbox that was only read on a page is written to by nobody before the owner agrees or the company answered from it.
      const mailboxes = new Set(facts.filter((f) => f.kind === 'contact_email').map((f) => (f.value as { email: string }).email))
      expect(h.mail.outbox.filter((m) => mailboxes.has(m.to))).toEqual([])
      // One customer's forms teach what was not known already, and to nobody else yet.
      const own = (await playbook.readAll('broker:blue-data-llc'))!
      expect(own.facts.find((f) => f.kind === 'channel')).toMatchObject({ value: { channel: 'form', works: true }, customers: 1, standing: 'proposed' })
    } finally {
      await h.close()
    }
  }, 60_000)
})
