// A report as one file to keep: a search, a removal at a site, or a request to a company. A web page with everything in it (words,
// letters in full, pictures), no script and nothing fetched, so it opens on any computer or phone in ten years and prints on Letter
// or A4. It is made here, so the web and the phones get the same file. docs/customer-updates.md "Files to keep".
//
// Everything that came from a site or a company is text here, escaped, never markup. A picture is the file as it was taken: its
// sha256 stands beside it, so a copy can be checked. Dates are written out with their zone, unlike in the app: a file is read later.

import { createHash } from 'node:crypto'
import type { PageBrief, PageStory, RequestReport, SearchReport, SearchSite, StoryProof, StoryStep } from '@sepia/contracts'
import { WANTS_SAID, wantsFirst } from '@sepia/contracts'
import { color, logoMark } from '@sepia/brand'
import { clockTime, dayName, localTime } from './time-zone.ts'
import { Count, num, upper } from './voice.ts'
import type { Deps } from './wiring.ts'

/** Pictures in one file, together. Past this they are named with their fingerprint, and are in the export. */
export const FILE_PICTURES_MAX = 30 * 1024 * 1024

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
/** Bidirectional controls out: a page's text must not turn the words around it. */
const text = (s: string | null | undefined) => esc((s ?? '').replace(/[\u202a-\u202e\u2066-\u2069]/g, ''))

export interface FileContext {
  /** Whose report it is. */
  name: string
  tz: string
  now: number
}

/** Finds the bytes behind a picture's address, for this profile only. Null: there is none any more. */
async function pictureBytes(deps: Deps, profileId: string, url: string): Promise<Buffer | null> {
  const { store } = deps
  const path = url.startsWith(`${deps.env.publicUrl}/api/`) ? url.slice(deps.env.publicUrl.length + 5) : ''
  const at = (re: RegExp) => path.match(re)?.slice(1).map(decodeURIComponent)
  const listing = at(/^people-search\/listings\/([^/]+)\/screenshot$/)
  const attempt = at(/^people-search\/attempts\/([^/]+)\/screenshot$/)
  const optOut = at(/^people-search\/opt-outs\/([^/]+)\/screenshot$/)
  const form = at(/^requests\/([^/]+)\/form-runs\/([^/]+)\/screenshot$/)
  const key = listing ? (await store.getListing(profileId, listing[0]!))?.screenshotKey
    : attempt ? (await store.getAttempt(profileId, attempt[0]!))?.screenshotKey
    : optOut ? (await store.listOptOutRuns(profileId)).find((r) => r.id === optOut[0])?.screenshotKey
    : form ? (await store.getFormRun(profileId, form[1]!))?.screenshotKey : null
  return key ? store.readFile(key) : null
}

const CSS = `
@page{margin:18mm 16mm 20mm}
*{box-sizing:border-box}
body{margin:0;background:${color.paper};color:${color.ink};font:400 16px/1.5 Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
main{max-width:44em;margin:0 auto;padding:40px 24px 64px}
header{display:flex;align-items:center;gap:10px;color:${color.muted};font-size:14px;margin-bottom:44px}
header svg{flex:none}
h1{font-size:34px;line-height:1.1;letter-spacing:-.028em;font-weight:500;margin:0 0 14px;text-wrap:balance}
h2{font-size:21px;line-height:1.3;font-weight:500;margin:44px 0 10px}
h3{font-size:17px;line-height:1.35;font-weight:500;margin:26px 0 2px}
p{margin:0 0 6px;overflow-wrap:anywhere}
.lead{font-size:19px;line-height:1.5;margin-bottom:22px}
.quiet{color:${color.muted}}
.small{font-size:14px;color:${color.muted}}
.addr{font:12.5px/1.6 "Geist Mono",ui-monospace,Menlo,monospace;color:${color.muted};overflow-wrap:anywhere}
.sheet{background:#fff;padding:18px 20px;margin:12px 0 8px;font:12.5px/1.6 "Geist Mono",ui-monospace,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.sheet b{font-weight:400;color:${color.muted}}
mark{background:#DDC9B6;color:inherit;padding:0 2px}
figure{margin:12px 0 8px;break-inside:avoid}
figure img{display:block;max-width:100%;max-height:230mm;border:1px solid ${color.line}}
section{break-inside:auto}
h2,h3{break-after:avoid}
footer{margin-top:56px;color:${color.muted};font-size:14px}
@media print{body{background:#fff}main{max-width:none;padding:0}.sheet{border:1px solid ${color.line}}}
`

class Page {
  private readonly out: string[] = []
  private left = FILE_PICTURES_MAX
  constructor(private readonly deps: Deps, private readonly profileId: string, readonly c: FileContext) {}

  when = (at: number) => clockTime(at, this.c.tz)
  add(...html: string[]) {
    this.out.push(...html)
  }
  h2 = (s: string) => this.add(`<h2>${text(s)}</h2>`)
  h3 = (s: string) => this.add(`<h3>${text(s)}</h3>`)
  p = (s: string | null | undefined, cls = '') => {
    if (s) this.add(`<p${cls ? ` class="${cls}"` : ''}>${text(s)}</p>`)
  }

  async picture(url: string | null, alt: string, sha256: string | null = null): Promise<void> {
    if (!url) return
    const png = await pictureBytes(this.deps, this.profileId, url)
    if (!png) return this.p('The picture is not kept any more.', 'small')
    const sum = createHash('sha256').update(png).digest('hex')
    if (png.length > this.left) return this.p(`This picture did not fit in the file. It is in your download of everything. Its sha256 is ${sum}.`, 'small')
    this.left -= png.length
    this.add(`<figure><img alt="${text(alt)}" src="data:image/png;base64,${png.toString('base64')}"><figcaption class="addr">sha256 ${sum}${sha256 && sha256 !== sum ? ` (when it was taken: ${text(sha256)})` : ''}</figcaption></figure>`)
  }

  async proof(p: StoryProof | null): Promise<void> {
    if (!p) return
    if ('text' in p) {
      let body = text(p.text)
      for (const m of p.marks) if (m.trim()) body = body.split(text(m)).join(`<mark>${text(m)}</mark>`)
      this.add(`<div class="sheet"><b>From</b> ${text(p.from)}\n<b>To</b> ${text(p.to)}\n<b>Subject</b> ${text(p.subject)}\n\n${body}</div>`)
      return
    }
    if (p.type === 'form') {
      if (p.given?.length) this.p(`It was given: ${p.given.join(', ')}.`, 'small')
      if (p.pressedAt) this.p(`The button that sends it was pressed on ${this.when(p.pressedAt)}.`, 'small')
      if (p.answer) this.p(`The page said: “${p.answer}”`, 'small')
      this.p(p.finalUrl ?? p.startUrl, 'addr')
      return this.picture(p.picture, 'The form as our browser saw it')
    }
    if (p.answer) this.p(`The page said: “${p.answer}”`, 'small')
    this.p(p.url, 'addr')
    // The picture of a page we found is from the last search that saw it, not always from the first day.
    if (p.picture) this.p(`The picture is from ${this.when(p.at)}.`, 'small')
    if (p.picture) return this.picture(p.picture, 'The page as our browser saw it', p.sha256)
    this.p(p.pictureDeleted ? `Its picture was deleted after 30 days. Its sha256 was ${p.sha256}.` : 'No picture was taken.', 'small')
  }

  async step(s: StoryStep): Promise<void> {
    this.add('<section>')
    this.h3(s.title)
    this.p(this.when(s.at), 'small')
    this.p(s.detail)
    await this.proof(s.proof)
    this.add('</section>')
  }

  person(b: PageBrief) {
    const facts = [b.name, b.age != null ? String(b.age) : '', ...b.places].filter(Boolean).join(', ')
    if (facts) this.p(facts)
    if (b.relatives.length) this.p(`Named as relatives: ${b.relatives.join(', ')}.`)
    if (b.shows.includes('phone')) this.p('It also showed a phone number.')
    if (b.shownBy) this.p(`This is what ${b.shownBy.engine} showed, not the page itself.`, 'small')
    this.p(b.url, 'addr')
  }

  html(title: string): string {
    const made = `Made by Sepia Privacy for ${this.c.name} on ${this.when(this.c.now)}.`
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><meta name="robots" content="noindex"><title>${text(title)}</title><style>${CSS}</style></head>
<body><main><header>${MARK}<span>${text(made)}</span></header>
${this.out.join('\n')}
<footer>What a company says is its own word. What we checked has a picture or the page’s own answer, with the time.</footer></main></body></html>
`
  }
}

const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${logoMark.viewBox}" width="26" height="26" aria-hidden="true"><g fill="none" stroke="${color.ink}" stroke-width="${logoMark.strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${logoMark.paths.map((d) => `<path d="${d}"/>`).join('')}</g>${logoMark.eyes.map((e) => `<circle cx="${e.cx}" cy="${e.cy}" r="${e.r}" fill="${color.ink}"/>`).join('')}</svg>`

const WHY = { human_check: 'They asked for a human check', wants_first: 'They want something first', turned_away: 'They refused to let us look', unreadable: 'They could not be read', ours: 'They could not be searched, because of us' } as const
const ANSWER: Record<string, string> = { found: 'It listed people with this name.', none: 'It said it has nobody.', captcha_failed: 'It asked for a human check.', blocked: 'It refused to let us look.', failed: 'It could not be read.' }
/** Of the group: what we do about it. */
const WHY_NOTE: Partial<Record<keyof typeof WHY, string>> = { human_check: 'We do not get around those.', wants_first: 'An agreement, an email address, a card or an account. We give none of them for anybody.' }

export async function searchFile(deps: Deps, profileId: string, r: SearchReport, c: FileContext): Promise<string> {
  const p = new Page(deps, profileId, c)
  p.add(`<h1>${text(r.said)}</h1>`)
  p.p(`We searched on ${p.when(r.startedAt)}${r.finishedAt ? `, until ${p.when(r.finishedAt)}` : ''}. ${Count(r.sites, 'site')}: ${num(r.answered)} answered${r.noAnswer ? `, ${num(r.noAnswer)} did not` : ''}${r.waiting ? `, ${num(r.waiting)} not reached` : ''}.`, 'lead')
  if (r.lookedFor.names.length) p.p(`We looked for ${r.lookedFor.names.join(', ')}${r.lookedFor.places.length ? ` in ${r.lookedFor.places.join('; ')}` : ''}.`)
  p.p('What a page showed is of that day, or of the last time we saw it since. Whether it is gone is of the day this file was made.', 'small')
  const finding = async (f: SearchReport['found'][number]) => {
    p.add('<section>')
    p.h3(f.page.site)
    p.p(`${f.today.said}${f.today.at ? ` (${p.when(f.today.at)})` : ''}`)
    p.person(f.page)
    await p.picture(f.page.shownBy?.screenshotUrl ?? f.page.picture, `The page on ${f.page.site}`, f.page.shownBy?.screenshotSha256 ?? null)
    p.add('</section>')
  }
  if (r.found.length) p.h2(`${Count(r.found.length, 'page')} showed ${c.name}`)
  for (const f of r.found) await finding(f)
  if (r.possible.length) p.h2(`${Count(r.possible.length, 'page')} may show ${c.name}`)
  for (const f of r.possible) await finding(f)
  const site = async (s: SearchSite) => {
    p.add('<section>')
    p.h3(s.name)
    for (const a of s.attempts) {
      p.p(`${a.label}. ${wantsFirst(a) ? WANTS_SAID[wantsFirst(a)!] : (ANSWER[a.outcome] ?? '')} ${p.when(a.finishedAt)}.`)
      if (a.answer) p.p(`The page said: “${a.answer}”`, 'small')
      p.p(a.finalUrl ?? a.startUrl, 'addr')
      if (a.screenshotUrl) await p.picture(a.screenshotUrl, `What ${s.name} showed`, a.screenshotSha256)
      else if (a.screenshotSha256) p.p(`Its picture was deleted after 30 days. Its sha256 was ${a.screenshotSha256}.`, 'small')
    }
    if (!s.attempts.length && s.at) p.p(p.when(s.at), 'small')
    for (const u of s.unanswered) p.p(`No answer for ${u}.`, 'small')
    p.add('</section>')
  }
  if (r.nobody.length) {
    p.h2(`${Count(r.nobody.length, 'site')} showed nobody who fits`)
    p.p('That is what they answered that day. It does not prove that they hold nothing.')
    for (const s of r.nobody) await site(s)
  }
  if (r.others.length) {
    p.h2(`${Count(r.others.length, 'site')} showed somebody we do not keep`)
    p.p('It turned out to be somebody else, or nobody said who it was. What those pages showed is erased.')
    p.p(r.others.map((s) => s.name).join(', '))
  }
  for (const g of r.noAnswerBy) {
    p.h2(`${WHY[g.why]}: ${g.sites.length}`)
    p.p([WHY_NOTE[g.why], `${upper(c.name)} could still be listed there.`].filter(Boolean).join(' '))
    for (const s of g.sites) await site(s)
  }
  if (r.notReached.length) {
    p.h2(`${Count(r.notReached.length, 'site')} not reached in this search`)
    p.p(r.notReached.map((s) => s.name).join(', '))
  }
  if (r.engines.length) {
    p.h2('Search engines we asked')
    for (const e of r.engines) p.p(`${e.name}: ${e.query}. ${p.when(e.at)}.`)
  }
  return p.html(`Search for ${c.name}`)
}

export async function pageFile(deps: Deps, profileId: string, r: PageStory, c: FileContext): Promise<string> {
  const p = new Page(deps, profileId, c)
  p.add(`<h1>${text(r.site.name)}</h1>`)
  p.p(`${r.today.said}${r.today.at ? ` (${p.when(r.today.at)})` : ''}`, 'lead')
  if (r.page) p.person(r.page)
  p.h2('What happened')
  for (const s of r.steps) await p.step(s)
  if (r.next) p.p(r.next)
  return p.html(`${r.site.name}: the page about ${c.name}`)
}

export async function requestFile(deps: Deps, profileId: string, r: RequestReport, c: FileContext): Promise<string> {
  const p = new Page(deps, profileId, c)
  p.add(`<h1>${text(r.said[0])}</h1>`)
  p.p(r.said[1], 'lead')
  for (const f of r.facts) p.p(f)
  if (r.request.dueAt && r.request.sentAt) p.p(`We asked for an answer by ${dayName(localTime(r.request.dueAt, c.tz).day, '')}.`)
  if (r.endedAt) p.p(`It ended on ${p.when(r.endedAt)}.`)
  p.p(`The number of the request is ${r.request.ref}. The company is listed as ${r.request.broker}${r.request.site ? `, ${r.request.site}` : ''}.`, 'small')
  p.h2('What happened')
  if (!r.steps.length) p.p('Nothing has gone out yet.')
  for (const s of r.steps) await p.step(s)
  if (r.next) {
    p.h2('What comes next')
    p.p(r.next)
  }
  return p.html(`${r.request.broker}: the request for ${c.name}`)
}
