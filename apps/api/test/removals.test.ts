import { expect, it } from 'vitest'
import { removalReport } from '../src/removals.ts'

it('lists what is stuck, worst first, and leaves out what works', () => {
  const b = (brokerId: string, states: Record<string, number>, forms = {}, mail = {}) => ({ brokerId, states, forms, mail, lastFormAt: null })
  const text = removalReport({ brokers: [b('fine', { deleted: 3 }), b('a', { form_needed: 1, sent: 1 }, { failed: 2 }), b('worst', { form_needed: 4 }, { captcha_failed: 8 })], sites: [{ siteId: 'ok', submitted: 1, failed: 0, captcha: 0 }, { siteId: 'hard', submitted: 0, failed: 1, captcha: 2 }], unverifiedMail: [{ domain: 'acme.helpdesk.example', reason: 'auth_failed', n: 7 }] }, new Map([['worst', 'Worst Broker']]))
  expect(text).toMatch(/^3 of 9 requests finished/)
  expect(text.indexOf('Worst Broker')).toBeLessThan(text.indexOf('  a '))
  expect(text).toContain('human check 2')
  expect(text).not.toMatch(/fine|\bok\b/)
  // Mail that failed the sender check, by sender domain: where a broker's helpdesk first shows up.
  expect(text).toContain('acme.helpdesk.example')
  expect(text).toMatch(/auth failed 7/)
})
