// What a marketing email looks like: campaign files (markdown with front matter) rendered into a short HTML part and
// a text part, in the brand (paper and ink, Geist with system fallbacks, the line logo as an inline image). Pure: no
// I/O except reading the logo once. docs/marketing.md "Writing a campaign".
//
// Every email carries, whatever the campaign says: why the person gets it, Postmark's unsubscribe link (broadcast
// streams), our own one-click unsubscribe link, and the company's postal address (CAN-SPAM). Without a postal address
// nothing renders for sending.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const LOGO_CID = 'sepia-logo'
let logo: Buffer | null = null
/** The lockup as a 2x PNG (apps/api/marketing/assets/logo.png), attached inline: nothing loads from a server. */
export function logoImage(): { contentId: string; filename: string; contentType: string; content: Buffer } {
  logo ??= readFileSync(join(import.meta.dirname, '../marketing/assets/logo.png'))
  return { contentId: LOGO_CID, filename: 'sepia-privacy.png', contentType: 'image/png', content: logo }
}

export class CampaignError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CampaignError'
  }
}

export interface Campaign {
  /** Front matter `id`, else the file name without `.md`. The key that stops a second send. */
  id: string
  subject: string
  preheader: string
  /** Front matter `segment` (optional default for `send`). */
  segment: string | null
  body: string
  /** sha256 of the whole file. */
  hash: string
}

const ID = /^[a-z0-9][a-z0-9-]{1,62}$/

/** Parses a campaign file: `---` front matter (`subject` required; `preheader`, `id`, `segment` optional), then markdown. */
export function parseCampaign(source: string, fileName: string): Campaign {
  const m = source.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!m) throw new CampaignError('a campaign starts with front matter: ---, subject: …, preheader: …, ---')
  const meta: Record<string, string> = {}
  for (const line of m[1]!.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const kv = line.match(/^([a-zA-Z_]+)\s*:\s*(.*)$/)
    if (!kv) throw new CampaignError(`front matter line not understood: ${line}`)
    meta[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^(['"])(.*)\1$/, '$2')
  }
  const subject = meta.subject ?? ''
  if (!subject) throw new CampaignError('front matter needs a subject')
  if (subject.length > 120) throw new CampaignError('subject is longer than 120 characters')
  const id = (meta.id || fileName.replace(/^.*[\\/]/, '').replace(/\.md$/i, '')).toLowerCase()
  if (!ID.test(id)) throw new CampaignError(`campaign id "${id}" must be 2-63 characters of a-z, 0-9 and -`)
  const body = m[2]!.trim()
  if (!body) throw new CampaignError('the campaign has no body')
  return { id, subject, preheader: meta.preheader ?? '', segment: meta.segment || null, body, hash: createHash('sha256').update(source).digest('hex') }
}

// ───────────────────────────── markdown (a small, safe subset) ─────────────────────────────
//
// Paragraphs, `#`/`##`/`###` headings, `-` and `1.` lists, **bold**, *italic*, [links](https://…), and a button: a
// paragraph that is only `[Label](https://…){.button}`. `{{name}}` variables are replaced first (escaped). Raw HTML
// is escaped, never passed through. Links must be https (or mailto); anything else is dropped to plain text.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const safeUrl = (u: string) => (/^(https:\/\/|mailto:)/i.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(u) ? u : null)

export function fillVariables(md: string, vars: Record<string, string | number>): string {
  return md.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, key: string) => {
    if (!(key in vars)) throw new CampaignError(`unknown variable {{${key}}} (known: ${Object.keys(vars).join(', ') || 'none'})`)
    return String(vars[key])
  })
}

type Block = { kind: 'p' | 'h1' | 'h2' | 'h3' | 'button'; text: string; url?: string } | { kind: 'ul' | 'ol'; items: string[] }

function blocks(md: string): Block[] {
  const out: Block[] = []
  for (const chunk of md.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const lines = chunk.split('\n').filter((l) => l.trim())
    if (!lines.length) continue
    const first = lines[0]!.trim()
    const h = first.match(/^(#{1,3})\s+(.*)$/)
    if (h && lines.length === 1) out.push({ kind: `h${h[1]!.length}` as 'h1', text: h[2]! })
    else if (lines.every((l) => /^\s*[-*]\s+/.test(l))) out.push({ kind: 'ul', items: lines.map((l) => l.replace(/^\s*[-*]\s+/, '')) })
    else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) out.push({ kind: 'ol', items: lines.map((l) => l.replace(/^\s*\d+[.)]\s+/, '')) })
    else {
      const b = lines.length === 1 ? first.match(/^\[([^\]]+)\]\(([^)\s]+)\)\{\.button\}$/) : null
      if (b) out.push({ kind: 'button', text: b[1]!, url: b[2]! })
      else out.push({ kind: 'p', text: lines.map((l) => l.trim()).join(' ') })
    }
  }
  return out
}

function inlineHtml(s: string, linkStyle: string): string {
  // Escape first, then turn the (escaped) markdown into tags; link URLs are checked before use.
  let t = esc(s)
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text: string, url: string) => {
    const ok = safeUrl(url.replace(/&amp;/g, '&'))
    return ok ? `<a href="${esc(ok)}" style="${linkStyle}">${text}</a>` : text
  })
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1<em>$2</em>')
  return t
}

function inlineText(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text: string, url: string) => (safeUrl(url) ? `${text} (${url})` : text))
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^*\w])[*_]([^*_]+)[*_](?=[^*\w]|$)/g, '$1$2')
}

/** Wraps plain text at 76 columns (URLs are never broken). */
function wrap(s: string, width = 76): string {
  const words = s.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    if (line && line.length + 1 + w.length > width) {
      lines.push(line)
      line = w
    } else line = line ? `${line} ${w}` : w
  }
  if (line) lines.push(line)
  return lines.join('\n')
}

// ───────────────────────────── the email ─────────────────────────────

// The brand's values (packages/brand/src/tokens.ts: paper, ink, muted, paper3, and the font stacks). Email clients
// rarely have Geist, so the system fallbacks carry it; hex only, since some clients drop rgba().
const C = { paper: '#F1EEE7', ink: '#1F1B18', muted: '#5F5852', rule: '#D9D4C9' }
const SANS = "'Geist', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
const MONO = "'Geist Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace"

export interface RenderInput {
  subject: string
  preheader: string
  /** Markdown with variables already filled. */
  markdown: string
  postalAddress: string
  /** Our one-click unsubscribe URL (signed token). */
  unsubscribeUrl: string
  /** postmark: Postmark's own unsubscribe link is placed in the footer too. */
  provider: 'postmark' | 'mailpit' | 'preview'
  /** Where "Settings" points. */
  settingsUrl: string
}

export class PostalAddressMissing extends CampaignError {
  constructor() {
    super('COMPANY_POSTAL_ADDRESS is empty: every marketing email must carry the company postal address (CAN-SPAM). Nothing was sent.')
    this.name = 'PostalAddressMissing'
  }
}

export function renderMarketingEmail(r: RenderInput): { html: string; text: string } {
  // A preview may render without the address (it says so where the address goes); a send never does.
  let postal = r.postalAddress.trim()
  if (!postal && r.provider !== 'preview') throw new PostalAddressMissing()
  postal ||= '[COMPANY_POSTAL_ADDRESS is not set: sending refuses until it is]'
  const link = `color:${C.ink};text-decoration:underline;`
  const body = blocks(r.markdown)
    .map((b) => {
      switch (b.kind) {
        case 'h1':
        case 'h2':
        case 'h3': {
          const size = b.kind === 'h1' ? 26 : b.kind === 'h2' ? 21 : 17
          return `<h${b.kind[1]} style="margin:0 0 16px;font-family:${SANS};font-weight:500;font-size:${size}px;line-height:1.25;color:${C.ink};letter-spacing:-0.01em;">${inlineHtml(b.text, link)}</h${b.kind[1]}>`
        }
        case 'button': {
          const url = safeUrl(b.url!)
          if (!url) return `<p style="margin:0 0 16px;">${esc(b.text)}</p>`
          return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr><td style="background:${C.ink};border-radius:4px;"><a href="${esc(url)}" style="display:inline-block;padding:12px 20px;font-family:${MONO};font-size:13px;letter-spacing:0.01em;text-transform:uppercase;color:${C.paper};text-decoration:none;">${esc(b.text)}</a></td></tr></table>`
        }
        case 'ul':
        case 'ol':
          return `<${b.kind} style="margin:0 0 16px;padding-left:22px;">${b.items.map((i) => `<li style="margin:0 0 6px;">${inlineHtml(i, link)}</li>`).join('')}</${b.kind}>`
        default:
          return `<p style="margin:0 0 16px;">${inlineHtml(b.text, link)}</p>`
      }
    })
    .join('\n')

  const pm = r.provider === 'postmark' ? `<a href="{{{ pm:unsubscribe }}}" style="color:${C.muted};text-decoration:underline;">Unsubscribe</a> · ` : ''
  const footer =
    `<p style="margin:0 0 10px;">You’re getting this because you turned on Product updates in Sepia. ${pm}` +
    `<a href="${esc(r.unsubscribeUrl)}" style="color:${C.muted};text-decoration:underline;">Unsubscribe in one click</a>, ` +
    `or turn it off in <a href="${esc(r.settingsUrl)}" style="color:${C.muted};text-decoration:underline;">Settings</a>. ` +
    `Email about your account and your requests keeps coming either way. Sepia never shares your address.</p>` +
    `<p style="margin:0;">${esc(postal).replace(/\r?\n/g, ', ')}</p>`

  const preheader = r.preheader
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${esc(r.preheader)}${'&#8199;&#65279;&#847; '.repeat(40)}</div>`
    : ''

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${esc(r.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${C.paper};-webkit-text-size-adjust:100%;">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
<tr><td style="padding:0 0 24px;"><img src="cid:${LOGO_CID}" width="186" height="40" alt="Sepia Privacy" style="display:block;border:0;outline:none;"></td></tr>
<tr><td style="border-top:1px solid ${C.rule};padding:28px 0 12px;font-family:${SANS};font-size:16px;line-height:1.6;color:${C.ink};">
${body}
</td></tr>
<tr><td style="border-top:1px solid ${C.rule};padding:20px 0 0;font-family:${SANS};font-size:12px;line-height:1.6;color:${C.muted};">
${footer}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`

  const textBody = blocks(r.markdown)
    .map((b) => {
      switch (b.kind) {
        case 'h1':
        case 'h2':
        case 'h3':
          return inlineText(b.text).toUpperCase()
        case 'button':
          return `${b.text}:\n${b.url}`
        case 'ul':
          return b.items.map((i) => wrap(`- ${inlineText(i)}`)).join('\n')
        case 'ol':
          return b.items.map((i, n) => wrap(`${n + 1}. ${inlineText(i)}`)).join('\n')
        default:
          return wrap(inlineText(b.text))
      }
    })
    .join('\n\n')
  const text = [
    textBody,
    '--',
    wrap("You're getting this because you turned on Product updates in Sepia. Email about your account and your requests keeps coming either way. Sepia never shares your address."),
    ...(r.provider === 'postmark' ? ['Unsubscribe: {{{ pm:unsubscribe }}}'] : []),
    `Unsubscribe in one click: ${r.unsubscribeUrl}`,
    `Settings: ${r.settingsUrl}`,
    '',
    `${postal.replace(/\r?\n/g, ', ')}`,
  ].join('\n\n')
  return { html, text: text.replace(/\n{3,}/g, '\n\n') + '\n' }
}
