// SPF and DKIM verdicts from the `Authentication-Results` header (RFC 8601) that the receiving provider adds.
//
// What we trust, and why:
// - Only the top-most header block: the receiving provider prepends its results, so the first
//   `Authentication-Results` header is theirs. Some providers split results over several consecutive headers (Proton:
//   one per method, same authserv-id; iCloud: one per method from spf.icloud.com, dkim-verifier.icloud.com, ...), so
//   consecutive headers whose authserv-id belongs to the same organisational domain are read together. Anything
//   further down may have been written by the sender and is ignored.
// - Only verdicts aligned with the visible From domain count as `pass` (the DMARC idea): an attacker can easily get
//   `spf=pass` or `dkim=pass` for a domain they own while putting the broker in From. An unaligned pass is `none`.
// - When results for the same aligned domain conflict, `fail` wins. A `dmarc=fail` from the provider downgrades any
//   pass we computed to `none`.

export type Verdict = 'pass' | 'fail' | 'none' | 'unknown'

export interface AuthVerdicts {
  spf: Verdict
  dkim: Verdict
  /** The authserv-id of the header block used, '' when the provider omits it (Outlook), null when there was none. */
  authservId: string | null
}

interface ResInfo {
  method: string
  result: string
  props: Record<string, string>
}

/** Removes RFC 5322 comments `( ... )` (nested), leaving quoted strings intact. */
function stripComments(s: string): string {
  let out = ''
  let depth = 0
  let quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (quoted) {
      if (depth === 0) out += c
      if (c === '\\' && i + 1 < s.length) {
        if (depth === 0) out += s[i + 1]
        i++
      } else if (c === '"') quoted = false
      continue
    }
    if (c === '"' && depth === 0) {
      quoted = true
      out += c
    } else if (c === '(') depth++
    else if (c === ')' && depth > 0) {
      depth--
      if (depth === 0) out += ' '
    } else if (depth === 0) out += c
  }
  return out
}

function splitOutsideQuotes(s: string, sep: string): string[] {
  const parts: string[] = []
  let cur = ''
  let quoted = false
  for (const c of s) {
    if (c === '"') quoted = !quoted
    if (c === sep && !quoted) {
      parts.push(cur)
      cur = ''
    } else cur += c
  }
  parts.push(cur)
  return parts
}

function tokens(s: string): string[] {
  return s.match(/(?:[^\s"]+|"(?:[^"\\]|\\.)*")+/g) ?? []
}

function unquote(v: string): string {
  return v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v
}

/** Parses one header value (without the `Authentication-Results:` name). */
export function parseAuthenticationResults(value: string): { authservId: string; results: ResInfo[] } {
  const parts = splitOutsideQuotes(stripComments(value.replace(/\r?\n[ \t]+/g, ' ')), ';').map((p) => p.trim())
  let authservId = ''
  const first = parts[0] ?? ''
  const firstTokens = tokens(first)
  // Outlook writes no authserv-id: the first part is already "spf=pass ...".
  if (firstTokens[0] && !firstTokens[0].includes('=')) {
    authservId = firstTokens[0].toLowerCase()
    parts[0] = firstTokens.slice(1).filter((t) => !/^\d+$/.test(t)).join(' ')
  }
  const results: ResInfo[] = []
  for (const part of parts) {
    const toks = tokens(part)
    const head = toks[0]
    if (!head || !head.includes('=')) continue
    const [m, r] = head.split('=', 2) as [string, string]
    const method = m.toLowerCase().replace(/\/\d+$/, '')
    if (method === 'none' || !r) continue
    const props: Record<string, string> = {}
    for (const t of toks.slice(1)) {
      const eq = t.indexOf('=')
      if (eq <= 0) continue
      props[t.slice(0, eq).toLowerCase()] = unquote(t.slice(eq + 1))
    }
    results.push({ method, result: r.toLowerCase(), props })
  }
  return { authservId, results }
}

const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'ne', 'or', 'go', 'gob', 'nic'])

/** A small approximation of the organisational domain (no public suffix list): example.co.uk, example.com. */
export function orgDomain(domain: string): string {
  const labels = domain.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const tld = labels[labels.length - 1]!
  const sld = labels[labels.length - 2]!
  const n = tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2
  return labels.slice(-n).join('.')
}

/** Relaxed DMARC alignment. */
export function aligned(a: string, b: string): boolean {
  if (!a || !b) return false
  return orgDomain(a) === orgDomain(b)
}

function domainPart(v: string | undefined): string {
  if (!v) return ''
  const at = v.lastIndexOf('@')
  return (at < 0 ? v : v.slice(at + 1)).toLowerCase().replace(/[>\s]+$/, '')
}

export function mapResult(r: string): Verdict {
  switch (r) {
    case 'pass':
      return 'pass'
    case 'fail':
    case 'softfail':
    case 'hardfail':
    case 'permerror':
      return 'fail'
    case 'none':
    case 'neutral':
    case 'policy':
      return 'none'
    default:
      return 'unknown'
  }
}

/** Combines aligned verdicts: any aligned fail wins, then aligned pass; unaligned results only count as `none`. */
function combine(entries: { domain: string; verdict: Verdict }[], fromDomain: string): Verdict {
  if (!entries.length) return 'unknown'
  const mine = entries.filter((e) => aligned(e.domain, fromDomain))
  if (mine.some((e) => e.verdict === 'fail')) return 'fail'
  if (mine.some((e) => e.verdict === 'pass')) return 'pass'
  if (mine.some((e) => e.verdict === 'unknown')) return 'unknown'
  return 'none'
}

/**
 * `headers` are the values of every `Authentication-Results` header together with the position of the header line
 * in the message (top first), so "consecutive" can be checked. `fromDomain` is the domain of the visible From.
 */
export function verdictsFromAuthenticationResults(headers: { value: string; index: number }[], fromDomain: string): AuthVerdicts {
  if (!headers.length) return { spf: 'unknown', dkim: 'unknown', authservId: null }
  const sorted = [...headers].sort((a, b) => a.index - b.index)
  const top = parseAuthenticationResults(sorted[0]!.value)
  const block = [top]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.index !== sorted[i - 1]!.index + 1) break
    const next = parseAuthenticationResults(sorted[i]!.value)
    if (orgDomain(next.authservId) !== orgDomain(top.authservId)) break
    block.push(next)
  }
  const all = block.flatMap((b) => b.results)
  const spf = combine(
    all.filter((r) => r.method === 'spf').map((r) => ({ domain: domainPart(r.props['smtp.mailfrom'] ?? r.props['smtp.helo']), verdict: mapResult(r.result) })),
    fromDomain,
  )
  const dkim = combine(
    all.filter((r) => r.method === 'dkim').map((r) => ({ domain: domainPart(r.props['header.d'] ?? r.props['header.i']), verdict: mapResult(r.result) })),
    fromDomain,
  )
  const dmarcFailed = all.some((r) => r.method === 'dmarc' && mapResult(r.result) === 'fail')
  return {
    spf: dmarcFailed && spf === 'pass' ? 'none' : spf,
    dkim: dmarcFailed && dkim === 'pass' ? 'none' : dkim,
    authservId: top.authservId,
  }
}
