// How an email to a customer looks: sepiaprivacy.com, in one column. Paper with the line logo and a large centered
// headline in ink and grey; the paper runs into ink; on the ink the drawing of the person's list, or the one number or
// date the message is about; then paper again with the facts, and one button. The same frame for every email, the sign-in
// link included (docs/CONVENTIONS.md "The look of customer email"). The text part is written from the same object, in the
// same order.
//
// Nothing loads from a server: every picture is inside the message (notice-picture.ts), and the words are complete
// without them. So opening an email tells nobody anything, and no link carries a mark of who followed it. The one
// exception is the link that stops updates.
//
// The building blocks: a number with its line that fills up (`of`), day one beside today (`was`), and the looks of a
// section (contracts `UpdateSection.look`): a receipt for letters, two dated moments, dates to wait for, one large figure.

import { placesOf } from '@sepia/brand'
import type { InlineImage, PageMarks, UpdateLine, UpdateMessage, UpdatePace, UpdateSection } from '@sepia/contracts'
import type { Env } from './env.ts'
import { picture, type Drawings } from './notice-picture.ts'

export interface Letterhead {
  subject: string
  headline: [string, string]
  intro: string
  paragraphs: string[]
  sections: UpdateSection[]
  /** An absolute address. */
  button: { label: string; url: string } | null
  /** Said after the button, small. */
  after?: string[]
  marks: PageMarks | null
  before?: PageMarks | null
  /** The drawings of `marks` and `before`. Without them the numbers stand alone. */
  drawings?: Drawings | null
  /** Small print, last: why this came and how to change it. `[label](https://…)` is a link. */
  footer: string[]
}

export interface Rendered {
  subject: string
  text: string
  html: string
  inline: InlineImage[]
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const link = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g
const SANS = "'Geist',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif"
const MONO = "'Geist Mono',ui-monospace,'SF Mono',Menlo,Consolas,monospace"
/** The brand's values (packages/brand/src/tokens.ts; updates-rules.test.ts holds the two together), and hairlines as solid colors for old mail programs. */
export const C = {
  paper: '#F1EEE7', paper2: '#E6E2D9', ink: '#1F1B18', muted: '#5F5852', quiet: '#716A64', rule: '#D3CEC4', track: '#D9D4C9',
  onInk: '#F1EEE7', onInkMuted: '#A19C96', sepiaOnInk: '#C99B76', ruleOnInk: '#3A3531', faintOnInk: '#8A837B',
} as const

// ───────────── the drawing: the person's list, as it stands ─────────────

/** What stands in each place of the drawing: one for each company, one for each page. Never more gaps than the numbers. */
export function drawing(m: PageMarks): { rows: ('open' | 'struck' | 'gone' | 'faint')[]; pages: ('up' | 'gone')[] } {
  const { list, pages } = placesOf(m)
  return { rows: list, pages }
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
/** A new round puts places back that were empty. The key says why. */
export const againText = (n: number) => `${n} of them said ${n === 1 ? 'it' : 'they'} deleted you and ${n === 1 ? 'was' : 'were'} asked again`
/** The drawing in words, for whoever cannot see it. */
export function marksText(m: PageMarks): string {
  const parts = [
    ...(m.open ? [`${m.open} still to write to`] : []),
    ...(m.struck ? [`${m.struck} written to and still open${m.again ? ` (${againText(m.again)})` : ''}`] : []),
    ...(m.gone ? [`${m.gone} ${m.gone === 1 ? 'says it' : 'say they'} deleted you`] : []),
    ...(m.faint ? [`${m.faint} closed without a deletion or stuck`] : []),
    ...(m.pagesUp + m.pagesGone ? [`${m.pagesGone} of ${count(m.pagesUp + m.pagesGone, 'page', 'pages')} gone`] : []),
  ]
  return parts.join(', ')
}

/** A stretch of the ring as it is drawn while a page still shows the person. */
const STRETCH = `<span style="display:inline-block;width:32px;height:4px;background:${C.onInk};vertical-align:middle;font-size:0;line-height:0;">&nbsp;</span>`
/** Under the drawing: what each kind of mark is, and how many there are. It says it all when pictures are off. */
function key(m: PageMarks): string {
  const mono = `font-family:${MONO};font-size:13px;line-height:1.4;`
  const row = (sample: string, n: string, text: string) =>
    `<tr><td width="52" style="${mono}border-top:1px solid ${C.ruleOnInk};padding:9px 0;color:${C.onInk};">${sample}</td><td style="${mono}border-top:1px solid ${C.ruleOnInk};padding:9px 12px;color:${C.onInkMuted};">${text}</td><td align="right" style="${mono}border-top:1px solid ${C.ruleOnInk};padding:9px 0;color:${C.onInk};white-space:nowrap;">${n}</td></tr>`
  const all = m.pagesUp + m.pagesGone
  const dots = `<span style="color:${C.onInkMuted};letter-spacing:4px;">&middot;&middot;&middot;</span>`
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0;">${[
    m.open ? row('NAME', `${m.open}`, 'not written to yet') : '',
    m.struck ? row(`<s style="color:${C.sepiaOnInk};">NAME</s>`, `${m.struck}`, m.again ? `written to, still open. ${againText(m.again)}.` : 'written to, still open') : '',
    m.gone ? row('&nbsp;', `${m.gone}`, m.gone === 1 ? 'says it deleted you' : 'say they deleted you') : '',
    m.faint ? row(`<span style="color:${C.faintOnInk};">NAME</span>`, `${m.faint}`, 'closed without a deletion, or stuck') : '',
    m.pagesUp ? row(STRETCH, `${m.pagesUp}`, m.pagesUp === 1 ? 'people-search page still up' : 'people-search pages still up') : '',
    m.pagesGone ? row(dots, `${m.pagesGone} of ${all}`, m.pagesGone === 1 ? 'page gone' : 'pages gone') : '',
  ].join('')}</table>`
}

// ───────────── the blocks ─────────────

const fg = (size: number, more = '') => `font-family:${SANS};font-size:${size}px;line-height:1.5;color:${C.ink};${more}`
const heading = (s: string, first: boolean) => `<h2 class="q" style="margin:${first ? 0 : 30}px 0 6px;font-family:${SANS};font-weight:500;font-size:16px;line-height:1.4;color:${C.quiet};">${esc(s)}</h2>`
const table = (rows: string, style = '') => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="${style}">${rows}</table>`

/** A number and what it counts. With `of`, a line under it that fills up as far as the number goes. */
function fact(l: UpdateLine, last: boolean, wide = !!l.of): string {
  const rule = l.of ? '' : `border-bottom:1px solid ${last ? 'transparent' : C.rule};`
  const cls = l.of || last ? 'i' : 'i r'
  if (l.n === null) return `<tr><td colspan="2" class="${cls}" style="${rule}padding:11px 0;${fg(15)}">${l.label ? `${esc(l.label)}: ` : ''}${esc(l.text)}</td></tr>`
  const n = `<td width="${wide ? 118 : 58}" valign="top" class="${cls}" style="${rule}padding:10px 12px 10px 0;font-family:${MONO};font-size:17px;line-height:1.35;color:${C.ink};white-space:nowrap;">${l.n}${l.of ? `<span class="q" style="font-size:13px;color:${C.quiet};"> of ${l.of}</span>` : ''}</td>`
  const row = `<tr>${n}<td valign="top" class="${cls}" style="${rule}padding:11px 0 10px;${fg(15)}">${esc(l.text)}</td></tr>`
  if (!l.of) return row
  // Never a full line for less than all of it, and never an empty one for something.
  const part = l.n >= l.of ? 100 : l.n <= 0 ? 0 : Math.min(99, Math.max(1, Math.round((l.n / l.of) * 100)))
  const cell = (width: number, cls: string, color: string) => (width ? `<td width="${width}%" class="${cls}" bgcolor="${color}" style="background:${color};height:3px;font-size:0;line-height:0;">&nbsp;</td>` : '')
  return `<tr><td colspan="2">${table(`<tr><td>${table(row)}</td></tr><tr><td>${table(`<tr>${cell(part, 'fill', C.ink)}${cell(100 - part, 'track', C.track)}</tr>`)}</td></tr>`, 'margin:0 0 8px;')}</td></tr>`
}

function compare(s: UpdateSection, first: boolean): string {
  const cell = (t: string | number, color: string, cls: string) => `<td width="76" align="right" class="${cls} r" style="border-bottom:1px solid ${C.rule};padding:10px 0;font-family:${MONO};font-size:17px;line-height:1.35;color:${color};">${t}</td>`
  const head = (t: string) => `<td width="76" align="right" class="q r" style="border-bottom:1px solid ${C.rule};padding:0 0 8px;font-family:${MONO};font-size:12px;line-height:1.4;color:${C.quiet};">${t}</td>`
  return table(
    `<tr><td class="r" style="border-bottom:1px solid ${C.rule};font-size:0;">&nbsp;</td>${head('Day one')}${head('Today')}</tr>` +
      s.lines.map((l) => (l.was === undefined ? fact(l, false) : `<tr><td class="i r" style="border-bottom:1px solid ${C.rule};padding:11px 12px 10px 0;${fg(15)}">${esc(l.text)}</td>${cell(l.was, C.quiet, 'q')}${cell(l.n ?? 0, C.ink, 'i')}</tr>`)).join(''),
    first ? '' : 'margin:26px 0 0;',
  )
}

/** The letter sheet from the front page: what went out, line by line, as a machine prints it. */
function receipt(s: UpdateSection): string {
  const mono = `font-family:${MONO};font-size:13px;line-height:1.5;`
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="sheet" style="margin:0 0 26px;border:1px solid ${C.rule};border-radius:4px;border-collapse:separate;"><tr><td style="padding:14px 20px;">${table(
    s.lines.map((l) => `<tr><td width="96" valign="top" class="q" style="padding:5px 12px 5px 0;${mono}color:${C.quiet};">${esc(l.label ?? '')}</td><td valign="top" class="i" style="padding:5px 0;${mono}color:${C.ink};">${l.n === null ? '' : `${l.n} `}${esc(l.text)}</td></tr>`).join(''),
  )}</td></tr></table>`
}

/** Before and after: the first moment quiet and struck through, the second in ink. */
function change(s: UpdateSection): string {
  const [a, b] = s.lines
  if (!a || !b) return ''
  const mono = `font-family:${MONO};font-size:12px;line-height:1.4;`
  const text = `font-family:${SANS};font-weight:500;font-size:18px;line-height:1.3;letter-spacing:-0.01em;`
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 26px;"><tr>
<td width="50%" valign="top" class="was" bgcolor="${C.paper2}" style="background:${C.paper2};padding:18px 18px 22px;"><p class="q" style="margin:0 0 18px;${mono}color:${C.muted};">${esc(a.label ?? '')}</p><p class="q" style="margin:0;${text}color:${C.muted};">${esc(a.text)}</p></td>
<td width="50%" valign="top" class="now" bgcolor="${C.ink}" style="background:${C.ink};padding:18px 18px 22px;"><p class="on" style="margin:0 0 18px;${mono}color:${C.onInkMuted};">${esc(b.label ?? '')}</p><p class="on1" style="margin:0;${text}color:${C.onInk};">${esc(b.text)}</p></td>
</tr></table>`
}

/** Days to wait for, each set large. On ink when the message is about nothing else. */
function dates(s: UpdateSection, onInk: boolean): string {
  const [ink, soft, rule] = onInk ? [C.onInk, C.onInkMuted, C.ruleOnInk] : [C.ink, C.muted, C.rule]
  const cls = onInk ? ['', '', ''] : ['i', 'm', 'r']
  return table(
    s.lines
      .map((l, i) => {
        const line = i ? `border-top:1px solid ${rule};` : ''
        return `<tr><td class="${i ? cls[2] : ''}" style="${line}padding:${i ? 16 : onInk ? 0 : 8}px 0 16px;"><p class="${cls[0]}${onInk ? ' big' : ''}" style="margin:0;font-family:${MONO};font-size:${onInk ? 38 : 24}px;line-height:1.15;letter-spacing:-0.03em;color:${ink};">${esc(l.label ?? '')}</p><p class="${cls[1]}" style="margin:6px 0 0;font-family:${SANS};font-size:15px;line-height:1.45;color:${soft};">${l.n === null ? '' : `${l.n} `}${esc(l.text)}</p></td></tr>`
      })
      .join(''),
  )
}

/** One number as the site sets its largest, and the others in a line below. Always on ink. */
function figure(s: UpdateSection): string {
  const [first, ...rest] = s.lines
  if (!first) return ''
  return `<p class="fig" style="margin:0;font-family:${SANS};font-weight:500;font-size:132px;line-height:0.95;letter-spacing:-0.06em;text-align:center;color:${C.onInk};">${first.n ?? ''}</p><p style="margin:10px 0 ${rest.length ? 34 : 0}px;font-family:${SANS};font-weight:500;font-size:19px;line-height:1.35;text-align:center;color:${C.onInk};">${esc(first.text)}</p>${
    rest.length ? table(rest.map((l) => `<tr><td width="58" valign="top" style="border-top:1px solid ${C.ruleOnInk};padding:11px 12px 11px 0;font-family:${MONO};font-size:15px;line-height:1.45;color:${C.onInk};">${l.n ?? ''}</td><td style="border-top:1px solid ${C.ruleOnInk};padding:11px 0;font-family:${SANS};font-size:15px;line-height:1.45;color:${C.onInkMuted};">${esc(l.text)}</td></tr>`).join('')) : ''
  }`
}

/**
 * The order of an email, the same in both parts: what stands on ink, then the receipt or the before and after, then
 * the paragraphs, then everything counted. On ink: the drawing, or else the figure or the dates the message is about.
 */
function arrange(m: Pick<Letterhead, 'sections' | 'marks'>): { hero: UpdateSection | null; first: UpdateSection[]; rest: UpdateSection[] } {
  const hero = m.marks ? null : (m.sections.find((s) => s.look === 'figure') ?? m.sections.find((s) => s.look === 'dates') ?? null)
  const others = m.sections.filter((s) => s !== hero)
  const leads = (s: UpdateSection) => s.look === 'receipt' || s.look === 'change'
  return { hero, first: others.filter(leads), rest: others.filter((s) => !leads(s)) }
}

const block = (s: UpdateSection, first: boolean): string =>
  s.look === 'receipt' ? receipt(s) : s.look === 'change' ? change(s) : s.look === 'dates' ? `${heading(s.title, first)}${dates(s, false)}` : s.lines.some((l) => l.was !== undefined) ? compare(s, first) : `${heading(s.title, first)}${table(s.lines.map((l, i) => fact(l, i === s.lines.length - 1, s.lines.some((x) => x.of))).join(''))}`

// ───────────── the email ─────────────

/**
 * A mail program shows the first words of an email in the list, and on a locked phone. This invisible run of blanks ends
 * that preview after the headline and the first sentence, which say nothing about the person.
 */
const PAUSE = `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${'&#847;&zwnj;&nbsp;'.repeat(120)}</div>`

/** Dark mode: the page turns to ink, as the app does, and what was ink on paper is paper on ink. The drawing stays as it is. */
const STYLE = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
a{color:inherit}
.half-line{text-wrap:balance}
.alt{display:none}
@media (max-width:520px){.pad{padding-left:22px!important;padding-right:22px!important}.head{font-size:32px!important}.fig{font-size:104px!important}.big{font-size:32px!important}}
@media (prefers-color-scheme:dark){
body,.page{background:${C.ink}!important}
.i{color:${C.onInk}!important}.m{color:#B2AEA7!important}.q{color:#9A958F!important}
.r{border-color:${C.ruleOnInk}!important}.sheet{border-color:#4A443F!important}
.btn{background:${C.paper}!important}.btn a{color:${C.ink}!important}
.fill{background:${C.paper}!important}.track{background:${C.ruleOnInk}!important}
.was{background:#2A2622!important}.now{background:${C.paper}!important}.on{color:${C.muted}!important}.on1{color:${C.ink}!important}
.logo{display:none!important}.alt{display:block!important}
.foot{border-top:1px solid ${C.ruleOnInk}!important}
}`

const image = (cid: string, width: number, alt: string, more = '') => `<img src="cid:${cid}" width="${width}" alt="${esc(alt)}" style="display:block;width:100%;max-width:${width}px;height:auto;margin:0 auto;border:0;font-family:${MONO};font-size:12px;line-height:1.5;color:${C.onInkMuted};${more}">`

export function render(m: Letterhead): Rendered {
  const { hero, first, rest } = arrange(m)
  const paper = (inner: string, pad: string) => `<tr><td class="pad page" bgcolor="${C.paper}" style="background:${C.paper};padding:${pad};">${inner}</td></tr>`
  const onInk = (inner: string, pad: string, cls = '') => `<tr><td class="pad${cls}" bgcolor="${C.ink}" style="background:${C.ink};padding:${pad};">${inner}</td></tr>`
  const edge = `<tr><td class="page" bgcolor="${C.paper}" style="background:${C.paper};font-size:0;line-height:0;"><img src="cid:${picture('edge').contentId}" width="600" alt="" style="display:block;width:100%;height:auto;border:0;"></td></tr>`

  const caption = (s: string) => `<p style="margin:14px 0 0;font-family:${MONO};font-size:13px;line-height:1.4;text-align:center;color:${C.onInkMuted};">${s}</p>`
  const d = m.drawings
  const art = !m.marks
    ? ''
    : d?.before && m.before
      ? `${table(`<tr><td class="half" width="50%" valign="top" style="padding:0 8px 0 0;">${image(d.before.contentId, 380, 'Your list on day one.')}${caption('Day one')}</td><td class="half" width="50%" valign="top" style="padding:0 0 0 8px;">${image(d.now.contentId, 380, 'Your list today. The numbers are below.')}${caption('Today')}</td></tr>`, 'margin:0 0 30px;')}`
      : d
        ? `<div style="padding:0 0 26px;">${image(d.now.contentId, 560, 'A drawing of your list. The numbers are below.')}</div>`
        : ''
  const ink = m.marks
    ? `${edge}${onInk(`${art}${key(m.marks)}`, d ? '20px 28px 30px' : '34px 40px 30px')}`
    : hero
      ? `${edge}${onInk(hero.look === 'figure' ? figure(hero) : dates(hero, true), '40px 40px 38px')}`
      : ''

  const p = (s: string) => `<p class="i" style="margin:0 0 16px;${fg(16, 'line-height:1.55;')}">${esc(s)}</p>`
  const button = m.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:34px auto 0;"><tr><td class="btn" align="center" bgcolor="${C.ink}" style="background:${C.ink};border-radius:4px;mso-padding-alt:16px 28px;"><a href="${esc(m.button.url)}" style="display:inline-block;padding:16px 28px;font-family:${MONO};font-size:13px;line-height:1.2;text-transform:uppercase;letter-spacing:0.01em;color:${C.paper};text-decoration:none;">${esc(m.button.label)}</a></td></tr></table>`
    : ''
  const body = `${first.map((s) => block(s, true)).join('')}${m.paragraphs.map(p).join('')}${rest.map((s, i) => block(s, !i && !first.length && !m.paragraphs.length)).join('')}${button}${(m.after ?? []).map((t) => `<p class="m" style="margin:26px 0 0;font-family:${SANS};font-size:14px;line-height:1.5;text-align:center;color:${C.muted};">${esc(t)}</p>`).join('')}`
  const foot = m.footer.map((f) => `<p style="margin:0 0 8px;">${esc(f).replace(link, (_, t: string, u: string) => `<a href="${u}" style="color:${C.onInk};text-decoration:underline;">${t}</a>`)}</p>`).join('')

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${esc(m.subject)}</title>
<style>${STYLE}</style>
</head>
<body class="page" style="margin:0;padding:0;background:${C.paper};-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="page" bgcolor="${C.paper}" style="background:${C.paper};"><tr><td align="center">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
${paper(`<img class="logo" src="cid:${picture('logo').contentId}" width="149" height="32" alt="Sepia Privacy" style="display:block;margin:0 auto;border:0;font-family:${SANS};font-size:17px;color:${C.ink};"><!--[if !mso]><!--><img class="alt" src="cid:${picture('logo-light').contentId}" width="149" height="32" alt="Sepia Privacy" style="display:none;margin:0 auto;border:0;font-family:${SANS};font-size:17px;color:${C.onInk};"><!--<![endif]-->`, '40px 40px 0')}
${paper(
  `<h1 class="head i" style="margin:0;font-family:${SANS};font-weight:500;font-size:40px;line-height:1.06;letter-spacing:-0.028em;text-align:center;color:${C.ink};"><span class="half-line" style="display:block;">${esc(m.headline[0])}</span>${m.headline[1] ? `<span class="half-line q" style="display:block;color:${C.quiet};">${esc(m.headline[1])}</span>` : ''}</h1>` +
    `<p class="m" style="margin:20px auto 0;max-width:400px;font-family:${SANS};font-size:17px;line-height:1.5;text-align:center;text-wrap:balance;color:${C.muted};">${esc(m.intro)}</p>${PAUSE}`,
  ink ? '48px 22px 26px' : '48px 22px 34px',
)}
${ink}
${body ? paper(body, ink ? '38px 40px 48px' : '0 40px 30px') : ''}
${ink ? '' : edge}
${onInk(`<div style="font-family:${SANS};font-size:13px;line-height:1.55;color:${C.onInkMuted};">${foot}</div>`, ink ? '26px 40px 34px' : '20px 40px 34px', ' foot')}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>
`
  return { subject: m.subject, text: textOf(m), html, inline: [picture('logo'), picture('logo-light'), picture('edge'), ...(m.marks && d ? [d.now, ...(d.before && m.before ? [d.before] : [])] : [])] }
}

/** One line as plain text. */
export function lineText(l: UpdateLine): string {
  if (l.was !== undefined) return `${l.text}: ${l.was}, now ${l.n}`
  if (l.label) return `${l.label}: ${l.n === null ? '' : `${l.n} `}${l.text}`
  if (l.n === null) return l.text
  return `${String(l.n).padStart(5)}${l.of ? ` of ${l.of} ` : '  '}${l.text}`
}

export function textOf(m: Letterhead): string {
  const { hero, first, rest } = arrange(m)
  const part = (s: UpdateSection) => `${s.lines.some((l) => l.was !== undefined) ? `${s.title} (day one, now)` : s.title}\n${s.lines.map(lineText).join('\n')}`
  return (
    [
      m.headline.filter(Boolean).join(' '),
      m.intro,
      ...(m.marks ? [`Your list today: ${marksText(m.marks)}.`] : []),
      ...(hero ? [part(hero)] : []),
      ...first.map(part),
      ...m.paragraphs,
      ...rest.map(part),
      ...(m.button ? [`${m.button.label}:\n${m.button.url}`] : []),
      ...(m.after ?? []),
      '--',
      ...m.footer.map((f) => f.replace(link, (_, t: string, u: string) => `${t} (${u})`)),
    ].join('\n\n') + '\n'
  )
}

/** Why it came: the setting in use, by the name Settings gives it. */
const PACE_LINE: Record<UpdatePace, string> = {
  right: 'Your updates come at the right pace.',
  everything: 'Your updates come as things happen.',
  daily: 'Your updates come as one daily note.',
  weekly: 'Your updates come once a week.',
  needs_me: 'You get only what needs you.',
}

/** The email for one update. `stopUrl` turns updates off without signing in; every other link opens the app. */
export function renderUpdate(m: UpdateMessage, o: { appUrl: string; stopUrl: string; drawings?: Drawings | null; pace?: UpdatePace }): Rendered {
  return render({
    ...m,
    drawings: o.drawings ?? null,
    button: m.button && { label: m.button.label, url: `${o.appUrl}${m.button.path}` },
    footer: [`${PACE_LINE[o.pace ?? 'right']} [Change how often](${o.appUrl}/settings) or [stop these updates](${o.stopUrl}). Email about signing in, security and your plan always comes.`, 'No tracking in this email.'],
  })
}

/** Discreet mode: what somebody reading over a shoulder may see. Plain text, no name of ours beyond the sending address. */
export const DISCREET = {
  sender: 'Account updates',
  update: { subject: 'An update is ready', text: 'An update is ready in your account.' },
  needs: { subject: 'Something needs an answer', text: 'Something in your account needs an answer.' },
  account: { subject: 'About your account', text: 'There is a message about your account.' },
} as const
export const discreetText = (kind: 'update' | 'needs' | 'account'): string => `${DISCREET[kind].text}\n\nSign in at the address you know to read it.\n\nTo change these emails, open Settings after you sign in.\n`

// ───────────── account email ─────────────

export const SUPPORT = 'privacy@sepiaprivacy.com'
type MailEnv = { env: Pick<Env, 'mode' | 'notifyDomain'> }
export const senderOf = (deps: MailEnv, name: string = 'Sepia Privacy') => `${name} <no-reply@${deps.env.notifyDomain}>`

/** Signing in, security, the plan, invitations. With no subject or first line that says more than a stranger may read. */
export interface AccountMail {
  subject: string
  headline: [string, string]
  intro: string
  /** What happened, as labels and values: the device and the time of a sign-in. */
  receipt?: [label: string, value: string][]
  /** The work so far, in numbers. */
  record?: UpdateLine[]
  paragraphs?: string[]
  button?: Letterhead['button']
  /** Said after the button, for whoever did not ask for this. */
  after?: string[]
  /** Why this came. The support address is added. */
  why?: string
  /**
   * What discreet mode says in its place. Only where not knowing costs the person something (a date they are charged on),
   * or where there is nothing left to sign in to (`last`). Everything else is one neutral sentence.
   */
  discreet?: { text: string; last?: true }
}

/** One layout for all of them, ready to send but for the address. In self mode it is plain text. */
export function accountMail(deps: MailEnv, m: AccountMail, discreet = false) {
  if (discreet) return { from: senderOf(deps, DISCREET.sender), subject: DISCREET.account.subject, text: m.discreet ? (m.discreet.last ? `${m.discreet.text}\n` : `${m.discreet.text}\n\nSign in at the address you know to read more.\n`) : discreetText('account') }
  const { html, text, inline } = render({
    subject: m.subject,
    headline: m.headline,
    intro: m.intro,
    paragraphs: m.paragraphs ?? [],
    sections: [
      ...(m.receipt?.length ? [{ title: 'What happened', look: 'receipt' as const, lines: m.receipt.map(([label, text]) => ({ n: null, label, text })) }] : []),
      ...(m.record?.length ? [{ title: 'Your record', lines: m.record }] : []),
    ],
    button: m.button ?? null,
    after: m.after ?? [],
    marks: null,
    footer: [`${m.why ?? 'This email is about your account, so it always comes.'} Questions: ${SUPPORT}`],
  })
  return { from: senderOf(deps), subject: m.subject, text, ...(deps.env.mode === 'self' ? {} : { html, inline }) }
}
