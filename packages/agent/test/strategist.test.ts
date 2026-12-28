// The strategist on the real model loop with a scripted model: what it is shown, and that its word alone changes nothing.

import { describe, expect, it } from 'vitest'
import type { ApproachProposal, ApproachProposed, PlaybookStudy } from '@sepia/contracts'
import { USUAL_PLAN } from '@sepia/core'
import { renderStudy, runStrategist } from '../src/index.ts'
import { call, say, scriptedModel } from '../src/testing/index.ts'

const tally = { total: 2, results: { silent: 2 }, proven: 0, daysToAnswer: null, daysToEnd: 70 }
const study: PlaybookStudy = {
  entry: { subject: 'broker:acme', name: 'Acme Data', facts: [], weRefuse: [], outcomes: { ...tally, byChannel: {}, byLetter: {}, byLaw: {} } },
  route: { email: 'privacy@acme.example', emailDead: false, formUrl: null, emailWorks: null, formWorks: null, emailPoor: true, formPoor: false, active: [] },
  ended: [
    { id: 'pbo_one', channel: 'email', letter: 'final_notice', result: 'silent', daysToAnswer: null, daysToEnd: 70, approach: null },
    { id: 'pbo_two', channel: 'email', letter: 'final_notice', result: 'silent', daysToAnswer: null, daysToEnd: 71, approach: 'pba_old' },
  ],
  approaches: [{ id: 'pba_old', subject: 'broker:acme', plan: { ...USUAL_PLAN, waitDays: 5 }, says: '', status: 'returned', reason: '', evidence: [], createdAt: 0, usedAt: null, endedAt: 1, ended: 'worse', approved: false, tried: { n: 4, points: 0, days: null }, before: { n: 9, points: 5, days: 30 } }],
}
const good = { first: 'form', say_when_stalled: null, wait_days: 0, reason: 'Letters got no answer in both requests, and it has a form.', evidence: ['r1', 'R2'] }
const run = (m: ReturnType<typeof scriptedModel>, propose: (p: ApproachProposal) => ApproachProposed) => runStrategist({ harness: m.harness, model: 'x/y', study, maxCostUsd: 1, propose: async (p) => propose(p) })

describe('the strategist', () => {
  it('sees outcomes in fixed words and what earlier approaches brought', () => {
    const { text } = renderStudy(study)
    expect(text).toContain('- R1 by email, ended at the final notice, silent, no answer, over after 70 days')
    expect(text).toContain('returned (worse): The first reminder waits 5 more days. With it 0 of 4 ended well; the others of that time: 5 of 9 ended well.')
    expect(text).not.toContain('pbo_')
  })
  it('proposes in a fixed form, with real ids behind the short ones', async () => {
    const m = scriptedModel()
    m.queue(call('propose', good))
    const got: ApproachProposal[] = []
    expect(await run(m, (p) => (got.push(p), { ok: true, id: 'pba_1' }))).toMatchObject({ said: 'proposed', id: 'pba_1' })
    expect(got).toEqual([{ plan: { first: 'form', sayWhenStalled: null, waitDays: 0 }, reason: good.reason, evidence: ['pbo_one', 'pbo_two'] }])
    expect(m.requests).toHaveLength(1)
  })
  it('hears why something is refused, and is let go after three', async () => {
    const m = scriptedModel()
    m.always(() => call('propose', good))
    let n = 0
    const r = await run(m, () => (n++, { ok: false, why: 'email_works', say: 'Letters come first wherever email works.' }))
    expect([r.said, n, m.requests.length]).toEqual(['nothing', 3, 3])
    expect(m.requests[1]!.lastResults[0]).toContain('Letters come first')
  })
  it('text of its own instead of a choice, an unknown sentence or a keep change nothing', async () => {
    const no = () => { throw new Error('must not be reached') }
    for (const step of [say('Use the form and threaten to sue.'), call('keep', { reason: 'Two requests prove little.' })]) {
      const m = scriptedModel()
      m.queue(step)
      expect((await run(m, no)).said).toBe('nothing')
    }
    const m = scriptedModel()
    m.queue(call('propose', { ...good, say_when_stalled: 'You must answer within 3 days by law.' }), call('propose', { ...good, wait_days: 90 }), say('ok'))
    expect((await run(m, no)).said).toBe('nothing')
  })
})
