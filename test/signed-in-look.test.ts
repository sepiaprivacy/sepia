// The signed-in app as its sources have it: words instead of small capitals and dots, one place for each thing, and every address that
// people and emails use still leads somewhere.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP = join(import.meta.dirname, '../apps/app')
const read = (p: string) => readFileSync(join(APP, p), 'utf8')
const files = ['app', 'src'].flatMap((d) => readdirSync(join(APP, d), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && !f.includes('admin')).map((f) => `${d}/${f}`))

describe('the look', () => {
  it('has no capitals and no size below 11', () => {
    for (const f of [...files, 'src/theme/tokens.ts']) {
      expect(read(f), f).not.toMatch(/textTransform/)
      for (const [, size] of read(f).matchAll(/fontSize: (\d+(?:\.\d+)?)/g)) expect(Number(size), f).toBeGreaterThanOrEqual(11)
    }
  })
  it('has no dots, pills, bars or cartoon in it', () => {
    for (const f of files) expect(read(f), f).not.toMatch(/<(Dot|PulseDot|Pill|Chip|Badge|StackBar|Sepia|ListGlobe)\b/)
  })
  it('stands on two materials that differ in the light and in the dark', async () => {
    const { light, dark, panelOf, sheetOf } = await import('../apps/app/src/theme/tokens')
    for (const c of [light, dark]) {
      expect(panelOf(c).bg).not.toBe(c.bg)
      expect(sheetOf(panelOf(c)).ink).toBe(light.ink)
      expect(sheetOf(panelOf(c)).bg).toBe(c.sheet)
    }
  })
})

describe('the addresses', () => {
  const page = (p: string) => ['', '(tabs)/'].some((d) => existsSync(join(APP, 'app', `${d}${p}.tsx`)))
  it('has the four places and What’s new', () => {
    for (const p of ['home', 'reports', 'information', 'settings', 'whats-new', 'help-us', 'search/[id]', 'removal/[listingId]', 'request/[ref]']) expect(page(p), p).toBe(true)
  })
  it('sends the old ones to where their content is now', () => {
    for (const [old, now] of [['progress', '/whats-new'], ['activity', '/whats-new'], ['requests', '/reports'], ['people-search', '/search/[id]'], ['your-information', '/information'], ['edit-profile', '/information']] as const) {
      expect(read(`app/${old}.tsx`), old).toContain('<Redirect')
      expect(read(`app/${old}.tsx`), old).toContain(now)
    }
    // A detail a site waits for: the card of an older email asks for it by name.
    expect(read('app/people-search.tsx')).toContain("pathname: '/information', params: { add }")
  })
  it('knows every page the server links to', () => {
    const api = join(import.meta.dirname, '../apps/api/src')
    const sources = ['news.ts', 'asks.ts', 'stories.ts', 'searches.ts', 'notice-words.ts', 'pages.ts'].map((f) => readFileSync(join(api, f), 'utf8')).join('\n')
    const paths = new Set([...sources.matchAll(/['`]\/(home|reports|information|settings|whats-new|help-us|search|removal|request|task|update|report|people-search|progress|mailbox|authorization|plan|people|onboarding|message)\b/g)].map((m) => m[1]!))
    expect(paths.size).toBeGreaterThan(5)
    for (const p of paths) expect(page(p) || existsSync(join(APP, 'app', p)), p).toBe(true)
  })
})

describe('a yes', () => {
  it('is taken only for pages that are on screen', () => {
    const q = read('src/asks/Question.tsx')
    // Elsewhere the button leads to the pages; the answers stand only beside them.
    expect(q).toMatch(/if \(!seen\)\s*return \([\s\S]{0,240}pathname: '\/help-us'/)
    expect(q).toContain('pages: ask.pages.map((p) => p.listingId)')
    const all = read('app/help-us.tsx')
    // In the list: beside the pages on the ink, or under them once they are opened, and folded away there is no answer to press.
    expect(all).toContain('pages={beside || (!about && ask.do.type !== \'approve\')}')
    expect(all.indexOf('<Pages ask={ask} />\n      </InPage>')).toBeLessThan(all.indexOf('<Question ask={ask} pages bare onDone={onDone} />\n      <Link role="button" quiet label="Hide the pages"'))
    expect(all).not.toMatch(/pages=\{ask\.do\.type !== 'approve'\}/)
    // On a phone the pages come before the answers.
    expect(all).toMatch(/\{wide \|\| !pages \? null : <OnInk>\{pages\}<\/OnInk>\}\s*<Question/)
  })
  it('to all pages at once needs each of them seen, and each button names its site', () => {
    const all = read('app/help-us.tsx')
    expect(all).toContain('const whole = n > 1 && ask.pages.every((p) => seen.has(p.listingId))')
    expect(all.match(/setSeen\(/g)).toHaveLength(1)
    expect(all).toMatch(/<Seen onSeen=\{\(\) => setSeen\(/)
    expect(read('src/frame/Seen.tsx')).toContain('measureInWindow')
    expect(all).toContain('label={`Take down ${page.site}`}')
    // Another page starts at its top.
    expect(all).toMatch(/scrollTo\(\{ y: 0/)
  })
  it('that was wrong is not said to be taken back at the site', () => {
    for (const f of files) expect(read(f), f).not.toMatch(/take our request back/)
    expect(read('src/lib/words.ts')).toContain('A request that already went out cannot be called back.')
  })
  it('nothing goes out before the button of the last step', () => {
    const s = read('src/onboarding/screens/FirstLetters.tsx')
    expect(s.match(/approveFirstLetters/g)).toHaveLength(1)
    expect(s).toMatch(/onPress=\{\(\) => approve\.mutate\(\)\}/)
  })
})
