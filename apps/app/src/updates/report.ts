import { color, drawingSvg, listGlobe, logoLockup, logoMark } from '@sepia/brand'
import type { PageMarks, ProgressReport, UpdateLine, UpdateSection } from '@sepia/contracts'
import { monthText } from './words'

const day = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
const line = (l: UpdateLine) => (l.was !== undefined ? `  ${l.text}: ${l.was} on day one, ${l.n} today` : `  ${l.label ? `${l.label}: ` : ''}${l.n === null ? '' : `${l.n}${l.of ? ` of ${l.of}` : ''} `}${l.text}`)

/** A report as plain text, for a phone's share sheet. `names`: the person's own copy, with companies and sites. */
export function reportText(r: ProgressReport, names: boolean): string {
  const m = r.message
  return `${[
    `SEPIA PRIVACY\n${day(r.from)} to ${day(r.to)}`,
    m.headline.filter(Boolean).join(' '),
    ...m.paragraphs,
    ...m.sections.map((s) => `${s.title}\n${s.lines.map(line).join('\n')}`),
    ...(r.months.length > 1 ? [`Month by month\n${r.months.map((x) => `  ${monthText(x.month)}: ${x.letters} letters, ${x.answered} answered, ${x.deleted} deleted, ${x.pagesGone} pages gone`).join('\n')}`] : []),
    ...(names && r.confirmations.length ? [`Said in writing\n${r.confirmations.map((c) => `  ${day(c.at)}  ${c.company} (${c.ref})${c.quote ? `\n    "${c.quote}"` : ''}`).join('\n')}`] : []),
    ...(names && r.pages.length ? [`Pages we checked\n${r.pages.map((p) => `  ${day(p.goneAt)}  ${p.site}: gone`).join('\n')}`] : []),
  ].join('\n\n')}\n`
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const CSS = `
@page{margin:16mm 15mm}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;color:${color.ink};font:400 10.5pt/1.5 Geist-Regular,Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
.m,td.n,th{font-family:GeistMono-Regular,"Geist Mono",ui-monospace,Menlo,monospace;font-weight:400}
.m{font-size:9pt;color:${color.muted}}
h1{font-size:28pt;line-height:1.05;letter-spacing:-.025em;font-weight:500;margin:34pt 0 18pt}h1 span{display:block;color:${color.faint}}
h2{font-size:12pt;font-weight:500;margin:24pt 0 6pt}
p{margin:0 0 7pt}
.ink{background:${color.ink};color:${color.onInk};border-radius:4px;padding:14pt 16pt;display:flex;gap:16pt;break-inside:avoid}
.ink div{flex:1;text-align:center}.ink svg{display:block;width:100%;height:auto}.ink .m{color:#B2AEA7}
table{width:100%;border-collapse:collapse}td,th{padding:5pt 0;border-bottom:1px solid #D3CEC4;vertical-align:baseline;text-align:left}
th{font-size:8.5pt;color:${color.muted}}td.n,th.n{text-align:right;width:62pt;white-space:nowrap}td.l{text-align:left;width:92pt}
tr{break-inside:avoid}h2{break-after:avoid}
.q{display:block;font-size:9pt;color:${color.muted}}
footer{margin-top:28pt;padding-top:8pt;border-top:1px solid #D3CEC4;font-size:8.5pt;color:${color.muted}}
`

const globe = (m: PageMarks) => drawingSvg(listGlobe(m, 700))
const table = (rows: string[], head = '') => `<table>${head ? `<thead><tr>${head}</tr></thead>` : ''}<tbody>${rows.join('')}</tbody></table>`

function section(s: UpdateSection): string {
  const compare = s.lines.some((l) => l.was !== undefined)
  const rows = s.lines.map((l) =>
    compare
      ? `<tr><td>${esc(l.text)}</td><td class="n">${l.was ?? ''}</td><td class="n">${l.n ?? ''}</td></tr>`
      : l.n === null
        ? `<tr><td colspan="2">${l.label ? `${esc(l.label)}: ` : ''}${esc(l.text)}</td></tr>`
        : `<tr><td class="n l">${l.n}${l.of ? ` of ${l.of}` : ''}</td><td>${esc(l.text)}</td></tr>`,
  )
  return `<h2>${esc(s.title)}</h2>${table(rows, compare ? '<th></th><th class="n">Day one</th><th class="n">Today</th>' : '')}`
}

/** The same on paper, for the browser's "Save as PDF". A page of its own: the app scrolls inside itself, and prints badly. */
export function reportHtml(r: ProgressReport, names: boolean): string {
  const { width, height, mark, word, wordPaths } = logoLockup
  const m = r.message
  const logo = `<svg width="${width * 0.75}" height="${height * 0.75}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Sepia Privacy"><g transform="translate(${mark.x} ${mark.y}) scale(${mark.scale})">${markSvg()}</g><g transform="translate(${word.x} ${word.y})" fill="${color.ink}">${wordPaths.map((d) => `<path d="${d}"/>`).join('')}</g></svg>`
  const art = m.marks ? `<div class="ink">${m.before ? `<div>${globe(m.before)}<span class="m">Day one</span></div>` : ''}<div>${globe(m.marks)}<span class="m">Today</span></div></div>` : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>sepia-${r.kind === 'year' ? 'year' : '90-days'}</title><style>${CSS}</style></head><body>${logo}<p class="m">${esc(day(r.from))} to ${esc(day(r.to))}</p><h1>${esc(m.headline[0])}<span>${esc(m.headline[1])}</span></h1>${art}<div style="height:14pt"></div>${[
    ...m.paragraphs.map((p) => `<p>${esc(p)}</p>`),
    ...m.sections.map(section),
    ...(r.months.length > 1 ? [`<h2>Month by month</h2>${table(r.months.map((x) => `<tr><td>${monthText(x.month)}</td>${[x.letters, x.answered, x.deleted, x.pagesGone].map((n) => `<td class="n">${n}</td>`).join('')}</tr>`), '<th></th><th class="n">Letters</th><th class="n">Answered</th><th class="n">Deleted</th><th class="n">Pages gone</th>')}`] : []),
    ...(names && r.confirmations.length ? [`<h2>Said in writing</h2>${table(r.confirmations.map((c) => `<tr><td>${esc(c.company)}${c.quote ? `<span class="q">“${esc(c.quote)}”</span>` : ''}</td><td class="n" style="width:auto"><span class="m">${c.ref}<br>${esc(day(c.at))}</span></td></tr>`))}`] : []),
    ...(names && r.pages.length ? [`<h2>Pages we checked</h2>${table(r.pages.map((p) => `<tr><td>${esc(p.site)}</td><td class="n" style="width:auto"><span class="m">gone ${esc(day(p.goneAt))}</span></td></tr>`))}`] : []),
  ].join('')}<footer>“Say they deleted” is the company’s own word. “Pages gone” are pages Sepia Privacy opened again itself.${names ? '' : ' This copy names no company, no site and no person.'}</footer></body></html>`
}

function markSvg(): string {
  return `<g fill="none" stroke="${color.ink}" stroke-width="${logoMark.strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${logoMark.paths.map((d) => `<path d="${d}"/>`).join('')}</g><g fill="${color.ink}">${logoMark.eyes.map((e) => `<circle cx="${e.cx}" cy="${e.cy}" r="${e.r}"/>`).join('')}</g>`
}

/** Web only: opens the browser's print window for this report alone. */
export function printReport(html: string): void {
  const doc = globalThis.document
  const frame = doc.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  doc.body.appendChild(frame)
  const page = frame.contentWindow!
  page.document.open()
  page.document.write(html)
  page.document.close()
  page.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 1000))
  // The typeface is the app's own, already on the page around it.
  doc.fonts?.forEach((f) => page.document.fonts?.add(f))
  void (page.document.fonts?.ready ?? Promise.resolve()).then(() => {
    page.focus()
    page.print()
  })
}
