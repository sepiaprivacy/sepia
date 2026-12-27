// The look of every email: each one there is, in light, in dark, with pictures off and as text. No database, no mail.
// docs/CONVENTIONS.md "The look of customer email".

import { describe, expect, it } from 'vitest'
import type { PageMarks } from '@sepia/contracts'
import { accountMail, C, lineText, renderUpdate, type Rendered } from '../src/notice-email.ts'
import { drawingsFor, drawList, picture } from '../src/notice-picture.ts'
import { accountSamples, samples } from '../src/notice-samples.ts'

const APP = 'https://app.example.com'
const o = { appUrl: APP, stopUrl: 'https://api.example.com/api/updates/stop?token=t' }
const env = { env: { mode: 'cloud' as const, notifyDomain: 'mail.example.com' } }
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const updates = samples()
const account = accountSamples(APP)
const drawn = await Promise.all(updates.map(async (u) => ({ ...u, mail: renderUpdate(u.message, { ...o, drawings: await drawingsFor(u.message) }) })))
const every: { name: string; mail: Rendered }[] = [...drawn, ...account.map((a) => ({ name: a.name, mail: accountMail(env, a.mail) as unknown as Rendered }))]

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

describe('every email', () => {
  it('carries its pictures inside, loads nothing, and holds no picture it does not show', () => {
    for (const { name, mail } of every) {
      const shown = [...mail.html.matchAll(/src="([^"]*)"/g)].map((m) => m[1]!)
      expect(shown.every((s) => s.startsWith('cid:')), name).toBe(true)
      expect(new Set(shown), name).toEqual(new Set(mail.inline.map((i) => `cid:${i.contentId}`)))
      expect(mail.html, name).not.toMatch(/url\(|<link|<script|@import|@font-face|srcset|background="/i)
      // Names of files are shown by some mail programs: they say nothing.
      for (const i of mail.inline) expect(i.filename, name).toMatch(/^(logo|logo-light|edge|list|list-before)\.png$/)
    }
  })
  it('has the logo with its name, one headline, one button at most, and says why it came', () => {
    for (const { name, mail } of every) {
      expect(mail.html, name).toContain('alt="Sepia Privacy"')
      expect(mail.html.match(/<h1/g), name).toHaveLength(1)
      expect(mail.html.match(/text-transform:uppercase/g)?.length ?? 0, name).toBeLessThanOrEqual(1)
      expect(mail.html, name).toMatch(/You get this because|always comes|last email you get/)
      // No picture stands in for words: each has a text, or is decoration and says so.
      expect(mail.html.match(/<img(?![^>]* alt=)/g), name).toBeNull()
      expect(mail.html, name).toContain('<html lang="en">')
      expect(mail.html.match(/<table(?! role="presentation")/g), name).toBeNull()
    }
  })
  it('fits: under what Gmail cuts off, and the pictures under 200 KB together', () => {
    for (const { name, mail } of every) {
      expect(Buffer.byteLength(mail.html), name).toBeLessThan(60_000)
      expect(mail.inline.reduce((n, i) => n + Buffer.from(i.content, 'base64').length, 0), name).toBeLessThan(200_000)
    }
  })
  it('has a dark dress for every color that would be lost on ink', () => {
    for (const { name, mail } of every) {
      const dark = mail.html.slice(mail.html.indexOf('prefers-color-scheme:dark'))
      expect(dark, name).toContain('.btn{')
      // Whatever is written in ink, muted or quiet on paper has a class that turns it over. What stands on ink stays.
      for (const tag of mail.html.slice(mail.html.indexOf('<body')).match(/<(p|td|h1|h2|span)\b[^>]*color:(#1F1B18|#5F5852|#716A64)[^>]*>/g) ?? []) {
        if (/(?<!-)color:/.test(tag) && !/background:#1F1B18/.test(tag)) expect(tag, name).toMatch(/class="[^"]*\b(i|m|q|on|on1)\b/)
      }
    }
  })
})

describe('an update', () => {
  it('says the same with pictures off, and in its text part', () => {
    for (const { name, message: m, mail } of drawn) {
      for (const line of m.sections.flatMap((s) => s.lines)) {
        expect(mail.html, name).toContain(esc(line.text))
        expect(mail.text, name).toContain(lineText(line))
        for (const extra of [line.label, line.was, line.of]) if (extra !== undefined) expect(mail.html, name).toContain(esc(String(extra)))
      }
      for (const p of m.paragraphs) expect(mail.html, name).toContain(esc(p))
      if (!m.marks) continue
      // The key under the drawing: every kind of mark there is, with its number.
      const key = [...mail.html.matchAll(/<td align="right"[^>]*white-space:nowrap;">(\d+(?: of \d+)?)<\/td>/g)].map((x) => x[1])
      const { open, struck, gone, faint, pagesUp, pagesGone } = m.marks
      expect(key, name).toEqual([open, struck, gone, faint].filter(Boolean).map(String).concat(pagesUp ? [String(pagesUp)] : [], pagesGone ? [`${pagesGone} of ${pagesUp + pagesGone}`] : []))
    }
  })
  it('a line fills up only as far as the number goes', () => {
    const bar = (n: number, of: number) => {
      const m = { ...updates[0]!.message, sections: [{ title: 'x', lines: [{ n, of, text: 'y' }] }] }
      return [...renderUpdate(m, o).html.matchAll(/<td width="(\d+)%" class="(fill|track)"/g)].map((x) => `${x[2]} ${x[1]}`)
    }
    expect(bar(1, 682)).toEqual(['fill 1', 'track 99'])
    expect(bar(681, 682)).toEqual(['fill 99', 'track 1'])
    expect(bar(682, 682)).toEqual(['fill 100'])
    expect(bar(0, 5)).toEqual(['track 100'])
  })
  it('goes without its drawing when there is nothing to draw or drawing fails', async () => {
    const m = updates.find((u) => u.message.marks)!.message
    expect(await drawingsFor({ marks: null })).toBeNull()
    expect(await drawingsFor({ marks: { open: 0, struck: 0, gone: 0, faint: 0, pagesUp: 0, pagesGone: 0 } })).toBeNull()
    const seen: unknown[] = []
    expect(await drawingsFor({ marks: { ...m.marks!, open: 0.5 } as PageMarks }, (e) => seen.push(e))).toBeNull()
    expect(seen).toHaveLength(1)
    const plain = renderUpdate(m, o)
    expect(plain.html).not.toContain('cid:sepia-list')
    expect(plain.html).toContain('not written to yet')
  })
  it('has the name in it with pictures off, in dark mode too, and does not read the numbers out twice', () => {
    for (const { name, mail } of drawn) {
      for (const logo of ['logo', 'logo-light']) expect(mail.html.match(new RegExp(`<img[^>]*cid:sepia-${logo}"[^>]*>`))![0], name).toContain('alt="Sepia Privacy"')
      const list = mail.html.match(/<img[^>]*cid:sepia-list"[^>]*>/)?.[0]
      if (list) expect(list, name).toMatch(/alt="[^"\d]*The numbers are below\."/)
    }
  })
  it('says how often they chose to be written to, and says once that nothing is tracked', () => {
    const m = updates[0]!.message
    expect(renderUpdate(m, { ...o, pace: 'weekly' }).text).toContain('Your updates come once a week. Change how often')
    expect(renderUpdate(m, o).text).toContain('Your updates come at the right pace.')
    expect(renderUpdate(m, o).text.match(/tracking/g)).toHaveLength(1)
  })
  it('draws the same list twice from memory', async () => {
    const m = { open: 5, struck: 3, gone: 1, faint: 0, pagesUp: 2, pagesGone: 1 }
    expect(await drawList(m, 300)).toBe(await drawList({ ...m }, 300))
  })
  it('names nobody and escapes what it is given', () => {
    const m = { ...updates[0]!.message, paragraphs: ['<img src=x onerror=1> & "quoted"'] }
    expect(renderUpdate(m, o).html).toContain('&lt;img src=x onerror=1&gt; &amp; &quot;quoted&quot;')
  })
})

describe('the pictures', () => {
  it('are PNG files of sixteen colors that a mail program can read', async () => {
    const { default: sharp } = await import('sharp')
    const png = await drawList({ open: 662, struck: 20, gone: 0, faint: 0, pagesUp: 17, pagesGone: 0 }, 1120)
    expect(png.length).toBeLessThan(150_000)
    expect(await sharp(png).metadata()).toMatchObject({ format: 'png', width: 1120, height: 1120 })
    // Twenty struck words among 662: the sepia is still there.
    const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
    let sepia = 0
    for (let i = 0; i < data.length; i += 3) if (data[i]! - data[i + 2]! > 60) sepia++
    expect(sepia).toBeGreaterThan(500)
    for (const name of ['logo', 'logo-light', 'edge'] as const) expect((await sharp(Buffer.from(picture(name).content, 'base64')).metadata()).hasAlpha, name).toBe(true)
  })
  it('every pair of colors for words can be read', () => {
    const pairs: [string, string][] = [[C.ink, C.paper], [C.muted, C.paper], [C.quiet, C.paper], [C.muted, C.paper2], [C.onInk, C.ink], [C.onInkMuted, C.ink], [C.sepiaOnInk, C.ink], ['#9A958F', C.ink], ['#B2AEA7', C.ink], ['#9A958F', '#2A2622']]
    for (const [a, b] of pairs) expect(contrast(a, b), `${a} on ${b}`).toBeGreaterThanOrEqual(4.5)
  })
})
