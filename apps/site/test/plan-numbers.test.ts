// The prices and the limits on AI work stand in three docs. They come from packages/core/src/plan.ts, and a page that has another
// number fails here, so a number that is changed there cannot stay old on a page.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { playProductId, productId, webProductId } from '../../../packages/contracts/src/index.ts'
import { PLAN_NUMBERS as N, PLAN_SIZES, planPriceUsd, sharedLimitUsd } from '@sepia/core'
import { readConfig } from '../../../packages/agent/src/config.ts'

const read = (path: string) => readFileSync(join(import.meta.dirname, '../../..', path), 'utf8')
/** A table row by its first cell, inside the part of the page that starts with this text. Bold is only looks. */
function row(doc: string, from: string, first: string): string[] {
  const at = doc.indexOf(from)
  expect(at, from).toBeGreaterThan(-1)
  const line = doc.slice(at).split('\n').find((l) => l.startsWith(`| ${first} |`))
  return (line ?? `| no row "${first}" after "${from}" |`).replace(/\*\*/g, '').split('|').slice(1, -1).map((c) => c.trim())
}

describe('the numbers of the plan in the docs', () => {
  const pricing = read('docs/PRICING.md')
  const limits = read('docs/spend-limits.md')
  const flat = (text: string) => text.replace(/\s+/g, ' ')

  it('are what the agent enforces', () => {
    const { caps } = readConfig({})
    expect([caps.yearUsd, caps.monthUsd, caps.addedYearUsd, caps.addedMonthUsd, caps.scanShare]).toEqual([N.aiFirstYearUsd, N.aiFirstMonthUsd, N.aiAddedYearUsd, N.aiAddedMonthUsd, N.aiScanShare])
  })

  it('the price is $69 for the first person and $49 for each added one, on the page and in the store products', () => {
    expect(PLAN_SIZES.map(planPriceUsd)).toEqual([69, 118, 167, 216, 265, 314, 363, 412, 461, 510])
    expect(pricing).toContain(`- $${N.firstUsd} for the first person and $${N.addedUsd} for each person added, up to ${N.maxPeople} people in total.`)
    expect(row(pricing, '## The plans', 'People covered').slice(1)).toEqual(PLAN_SIZES.map(String))
    expect(row(pricing, '## The plans', 'Price a year').slice(1)).toEqual(PLAN_SIZES.map((n) => `$${planPriceUsd(n)}`))
    for (const n of PLAN_SIZES) expect(row(pricing, '## Store products', String(n))).toEqual([String(n), `\`${productId(n)}\``, `\`${playProductId(n)}\``, `\`${webProductId(n)}\``, `$${planPriceUsd(n)}`])
    const billing = read('docs/billing.md')
    for (const n of PLAN_SIZES) {
      expect(row(billing, '### 2. App Store Connect', `\`${productId(n)}\``)[3] ?? billing, String(n)).toContain(`$${planPriceUsd(n)}.00`)
      expect(billing).toContain(`'${webProductId(n)}|${n === 1 ? 'Sepia Privacy' : `Sepia Privacy for ${n} people`}|${planPriceUsd(n)}00'`)
    }
  })

  it('the limit people on one plan share is on the page for every size, with the part kept for each', () => {
    for (const n of PLAN_SIZES.slice(1)) {
      const [year, month] = [sharedLimitUsd(N.aiFirstYearUsd, N.aiAddedYearUsd, n), sharedLimitUsd(N.aiFirstMonthUsd, N.aiAddedMonthUsd, n)]
      expect(row(limits, '### People on one plan share one limit', String(n))).toEqual([String(n), `$${year}`, `$${month}`, `$${(year / n / 2).toFixed(2)}, $${(month / n / 2).toFixed(2)}`])
    }
  })

  it('call the price a starting price, and nothing calls it proposed or waiting for approval', () => {
    for (const path of ['docs/PRICING.md', 'docs/billing.md', 'packages/core/src/plan.ts']) expect(read(path), path).toMatch(/starting price/i)
    expect(flat(pricing)).toContain('On sale on the web since 2026-12-28')
    for (const path of ['docs/PRICING.md', 'docs/spend-limits.md', 'docs/billing.md', 'docs/ROADMAP.md', 'CHANGELOG.md', 'packages/core/src/plan.ts', 'packages/brand/src/plans.ts', 'apps/app/storekit/README.md']) expect(flat(read(path)), path).not.toMatch(/\(proposed\)|proposed, not approved|prices are proposed|do not merge/i)
  })

  it('docs/billing.md has the id of every size in every store', () => {
    for (const n of PLAN_SIZES) expect(row(read('docs/billing.md'), '## Sizes, products and entitlements', String(n)).slice(1, 4)).toEqual([productId(n), playProductId(n), webProductId(n)].map((id) => `\`${id}\``))
  })
})
