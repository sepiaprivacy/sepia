import { expect, it } from 'vitest'
import { removalReport } from '../src/removals.ts'

it('lists what is stuck, worst first, and leaves out what works', () => {
  const b = (brokerId: string, states: Record<string, number>, forms = {}, mail = {}) => ({ brokerId, states, forms, mail, lastFormAt: null })
  const text = removalReport({ brokers: [b('fine', { deleted: 3 }), b('a', { form_needed: 1, sent: 1 }, { failed: 2 }), b('worst', { form_needed: 4 }, { captcha_failed: 8 })], sites: [{ siteId: 'ok', submitted: 1, failed: 0, captcha: 0 }, { siteId: 'hard', submitted: 0, failed: 1, captcha: 2 }], unverifiedMail: [{ domain: 'acme.helpdesk.example', reason: 'auth_failed', n: 7 }] }, new Map([['worst', 'Worst Broker']]))
  expect(text).toMatch(/^3 of 9 requests finished/)
  expect(text).toContain('Web form runs cost $0.00 so far.')
  expect(text.indexOf('Worst Broker')).toBeLessThan(text.indexOf('  a '))
  expect(text).toContain('human check 2')
  expect(text).not.toMatch(/fine|\bok\b/)
  // Mail that failed the sender check, by sender domain: where a broker's helpdesk first shows up.
  expect(text).toContain('acme.helpdesk.example')
  expect(text).toMatch(/auth failed 7/)
  expect(text).not.toMatch(/OUR SIDE|SPEND/)
})

it('puts what is wrong on our own side first: a long outage, and profiles over their spend cap', () => {
  const caps = { monthUsd: 3, yearUsd: 25 }
  const text = removalReport({ brokers: [], sites: [], unverifiedMail: [], outageAlerts: 2, overCap: 1 }, new Map(), false, caps)
  const lines = text.split('\n')
  expect(lines[0]).toBe("OUR SIDE: 2 times in the last 14 days a customer's browser work failed 8 tries in a row because our own browser or model was not available. Check the browser service, BROWSER_MODEL and the provider rules (OPENROUTER_ZDR, OPENROUTER_PROVIDERS). Each is retried once a day until it works.")
  expect(lines[1]).toBe('SPEND: 1 profile is over the spend cap ($3.00 in 30 days, $25.00 in a year). No browser work runs for them until their spend is back under it.')
  expect(lines[2]).toMatch(/^0 of 0 requests finished/)
})
