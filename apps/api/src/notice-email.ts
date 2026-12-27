// How an email to a customer looks: one column, the line logo, a large centered headline in ink and grey, one hard edge
// between paper and ink, facts in mono, one button. The same frame for every one of them, the sign-in link included
// (docs/CONVENTIONS.md "The look of customer email"). The text part is written from the same object, in the same order.
//
// Nothing loads from a server: the logo is inside the message, and the drawing is text. So opening an email tells
// nobody anything, and no link carries a mark of who followed it. The one exception is the link that stops updates.

import type { InlineImage, PageMarks, UpdateLine, UpdateMessage } from '@sepia/contracts'
import type { Env } from './env.ts'
import { LOGO_CID, logoImage } from './marketing-email.ts'

export interface Letterhead {
  subject: string
  headline: [string, string]
  intro: string
  paragraphs: string[]
  sections: { title: string; lines: UpdateLine[] }[]
  /** An absolute address. */
  button: { label: string; url: string } | null
  marks: PageMarks | null
  before?: PageMarks | null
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
/** The brand's values (packages/brand/src/tokens.ts; notices.test.ts holds the two together), and hairlines as solid colors for old mail programs. */
export const C = { paper: '#F1EEE7', ink: '#1F1B18', muted: '#5F5852', onInk: '#F1EEE7', sepiaOnInk: '#C99B76', rule: '#D3CEC4', quiet: '#7C746C' } as const

// ───────────── the drawing: the person's page, as it stands ─────────────

// Made-up fragments, the same for everybody: they name nobody and no company. Every second character is a digit and
// there are no vowels, so none of them can turn out to be a word.
const LETTERS = 'bcdfghjkmnpqrstvwxz'
const DIGITS = '23456789'
const mix = (n: number) => {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return (x ^ (x >>> 16)) >>> 0
}
const fragment = (i: number, length: number) => Array.from({ length }, (_, k) => ((from) => from[mix(i * 7 + k + 1) % from.length])(k % 2 ? DIGITS : LETTERS)).join('')

/**
 * One fragment for each company, so the drawing can never show more than the numbers: plain when nobody has written to
 * it, struck when somebody has, an empty space when the company says it deleted the person, faint when it ended in any
 * other way. Which place empties first is fixed, so the page of month three is the page of day one with holes in it.
 */
export function drawing(m: PageMarks): { rows: ('open' | 'struck' | 'gone' | 'faint')[]; pages: ('up' | 'gone')[] } {
  const total = m.open + m.struck + m.gone + m.faint
  const order = Array.from({ length: total }, (_, i) => i).sort((a, b) => mix(a + 101) - mix(b + 101) || a - b)
  const rows = new Array<'open' | 'struck' | 'gone' | 'faint'>(total)
  order.forEach((place, i) => (rows[place] = i < m.gone ? 'gone' : i < m.gone + m.faint ? 'faint' : i < m.gone + m.faint + m.struck ? 'struck' : 'open'))
  return { rows, pages: [...Array<'gone'>(m.pagesGone).fill('gone'), ...Array<'up'>(m.pagesUp).fill('up')] }
}

function drawingHtml(m: PageMarks, small = false): string {
  const { rows, pages } = drawing(m)
  if (!rows.length && !pages.length) return ''
  const cell = rows.map((k, i) => {
    const f = fragment(i, 3)
    return k === 'gone' ? '&nbsp;&nbsp;&nbsp;' : k === 'struck' ? `<s>${f}</s>` : k === 'faint' ? `<i>${f}</i>` : f
  })
  const size = small ? 8 : 10
  const big = pages.length ? `<div style="padding-top:14px;font-size:${small ? 12 : 15}px;line-height:1.5;letter-spacing:0.02em;">${pages.slice(0, 60).map((p, i) => (p === 'gone' ? '&nbsp;'.repeat(6) : fragment(9000 + i, 6))).join(' ')}</div>` : ''
  return `<div aria-hidden="true" class="page" style="font-family:${MONO};font-size:${size}px;line-height:1.55;color:${C.onInk};word-spacing:1px;text-align:left;">${cell.join(' ')}${big}</div>`
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
/** The drawing in words, for whoever cannot see it, and under it for everybody. */
export function marksText(m: PageMarks): string {
  const parts = [
    ...(m.open ? [`${m.open} still to write to`] : []),
    ...(m.struck ? [`${m.struck} written to`] : []),
    ...(m.gone ? [`${m.gone} ${m.gone === 1 ? 'says it' : 'say they'} deleted you`] : []),
    ...(m.faint ? [`${m.faint} ended another way or stuck`] : []),
    ...(m.pagesUp + m.pagesGone ? [`${m.pagesGone} of ${count(m.pagesUp + m.pagesGone, 'page', 'pages')} gone`] : []),
  ]
  return parts.join(', ')
}

// ───────────── the email ─────────────

/**
 * A mail program shows the first words of an email in the list, and on a locked phone. This invisible run of blanks ends
 * that preview after the headline and the first sentence, which say nothing about the person.
 */
const PAUSE = `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${'&#847;&zwnj;&nbsp;'.repeat(120)}</div>`

const factRow = (l: UpdateLine, last: boolean) => {
  const line = `border-bottom:1px solid ${last ? C.paper : C.rule};`
  return l.n === null
    ? `<tr><td colspan="2" style="${line}padding:11px 0;font-family:${SANS};font-size:15px;line-height:1.45;color:${C.ink};">${esc(l.text)}</td></tr>`
    : `<tr><td width="64" valign="top" style="${line}padding:10px 12px 10px 0;font-family:${MONO};font-size:17px;line-height:1.3;color:${C.ink};">${l.n}</td><td valign="top" style="${line}padding:11px 0;font-family:${SANS};font-size:15px;line-height:1.45;color:${C.ink};">${esc(l.text)}</td></tr>`
}

export function render(m: Letterhead): Rendered {
  const paper = (inner: string, pad: string) => `<tr><td class="pad" style="background:${C.paper};padding:${pad};">${inner}</td></tr>`
  const art = m.marks ? drawingHtml(m.marks) : ''
  const day1 = m.marks && m.before ? drawingHtml(m.before, true) : ''
  const caption = (s: string) => `<p style="margin:16px 0 0;font-family:${MONO};font-size:11px;line-height:1.5;color:${C.sepiaOnInk};">${esc(s)}</p>`
  const ink = art
    ? `<tr><td class="pad" style="background:${C.ink};padding:32px 40px;">${
        day1 && m.before
          ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="48%" valign="top">${day1}${caption('Day one')}</td><td width="4%"></td><td width="48%" valign="top">${drawingHtml(m.marks!, true)}${caption('Today')}</td></tr></table>`
          : art
      }${caption(marksText(m.marks!))}</td></tr>`
    : `<tr><td style="background:${C.ink};font-size:0;line-height:0;height:14px;">&nbsp;</td></tr>`
  const p = (s: string) => `<p style="margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:1.55;color:${C.ink};">${esc(s)}</p>`
  const sections = m.sections.map(
    (s) => `<h2 style="margin:20px 0 4px;font-family:${SANS};font-weight:500;font-size:16px;line-height:1.4;color:${C.quiet};">${esc(s.title)}</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${s.lines.map((l, i) => factRow(l, i === s.lines.length - 1)).join('')}</table>`,
  )
  const button = m.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:28px auto 4px;"><tr><td style="background:${C.ink};border-radius:4px;"><a href="${esc(m.button.url)}" style="display:inline-block;padding:15px 26px;font-family:${MONO};font-size:13px;line-height:1.2;text-transform:uppercase;color:${C.paper};text-decoration:none;">${esc(m.button.label)}</a></td></tr></table>`
    : ''
  const foot = m.footer.map((f) => `<p style="margin:0 0 8px;">${esc(f).replace(link, (_, t: string, u: string) => `<a href="${u}" style="color:${C.muted};text-decoration:underline;">${t}</a>`)}</p>`).join('')

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${esc(m.subject)}</title>
<style>
.page s{color:${C.sepiaOnInk};text-decoration:line-through}.page i{color:#6B645D;font-style:normal}
@media (max-width:480px){.pad{padding-left:22px!important;padding-right:22px!important}.head{font-size:30px!important}}
</style>
</head>
<body style="margin:0;padding:0;background:${C.paper};-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper};"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
${paper(`<img src="cid:${LOGO_CID}" width="149" height="32" alt="Sepia Privacy" style="display:block;margin:0 auto;border:0;">`, '36px 40px 0')}
${paper(
  `<h1 class="head" style="margin:0;font-family:${SANS};font-weight:500;font-size:38px;line-height:1.08;letter-spacing:-0.025em;text-align:center;color:${C.ink};">${esc(m.headline[0])}${m.headline[1] ? `<br><span style="color:${C.quiet};">${esc(m.headline[1])}</span>` : ''}</h1>` +
    `<p style="margin:20px auto 0;max-width:420px;font-family:${SANS};font-size:17px;line-height:1.5;text-align:center;color:${C.muted};">${esc(m.intro)}</p>${PAUSE}`,
  '44px 40px 40px',
)}
${ink}
${paper(`${m.paragraphs.map(p).join('')}${sections.join('')}${button}`, '32px 40px 36px')}
<tr><td class="pad" style="background:${C.paper};border-top:1px solid ${C.rule};padding:20px 40px 40px;font-family:${SANS};font-size:12px;line-height:1.6;color:${C.muted};">${foot}</td></tr>
</table>
</td></tr></table>
</body>
</html>
`
  const logo = logoImage()
  return { subject: m.subject, text: textOf(m), html, inline: [{ contentId: logo.contentId, filename: logo.filename, contentType: 'image/png', content: logo.content.toString('base64') }] }
}

export function textOf(m: Letterhead): string {
  const lines = (ls: UpdateLine[]) => ls.map((l) => (l.n === null ? l.text : `${String(l.n).padStart(5)}  ${l.text}`)).join('\n')
  return (
    [
      m.headline.filter(Boolean).join(' '),
      m.intro,
      ...(m.marks ? [`Your page today: ${marksText(m.marks)}.`] : []),
      ...m.paragraphs,
      ...m.sections.map((s) => `${s.title}\n${lines(s.lines)}`),
      ...(m.button ? [`${m.button.label}:\n${m.button.url}`] : []),
      '--',
      ...m.footer.map((f) => f.replace(link, (_, t: string, u: string) => `${t} (${u})`)),
    ].join('\n\n') + '\n'
  )
}

/** The email for one update. `stopUrl` turns updates off without signing in; every other link opens the app. */
export function renderUpdate(m: UpdateMessage, o: { appUrl: string; stopUrl: string }): Rendered {
  return render({
    ...m,
    button: m.button && { label: m.button.label, url: `${o.appUrl}${m.button.path}` },
    footer: ['You get this because Sepia Privacy works for you.', `[Change how often](${o.appUrl}/settings) or [stop these updates](${o.stopUrl}). Email about signing in, security and your plan still comes.`, 'We do not know whether you opened this. There is nothing in it that reports back.'],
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
  paragraphs?: string[]
  button?: Letterhead['button']
  /** Why this came. The support address is added. */
  why?: string
}

/** One layout for all of them, ready to send but for the address. In self mode it is plain text. */
export function accountMail(deps: MailEnv, m: AccountMail, discreet = false) {
  if (discreet) return { from: senderOf(deps, DISCREET.sender), subject: DISCREET.account.subject, text: discreetText('account') }
  const { html, text, inline } = render({ subject: m.subject, headline: m.headline, intro: m.intro, paragraphs: m.paragraphs ?? [], sections: [], button: m.button ?? null, marks: null, footer: [`${m.why ?? 'This email is about your account, so it always comes.'} Questions: ${SUPPORT}`] })
  return { from: senderOf(deps), subject: m.subject, text, ...(deps.env.mode === 'self' ? {} : { html, inline }) }
}
