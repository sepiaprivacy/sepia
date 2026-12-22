import type { Broker } from '@sepia/core'

export interface RegistryBroker {
  source: string
  sourceId: string
  name: string
  dba?: string
  website?: string
  email?: string
  privacyUrl?: string
  stats: { deleteRequests?: number; deleteDenied?: number; deleteMedianDays?: number }
}

export interface BrokerRecord extends Broker {
  stats: RegistryBroker['stats']
}

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((f) => f.trim()))
}

const EMAIL = /^[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}$/i

export function cleanEmail(value?: string): string | undefined {
  const first = (value ?? '').split(/[\s,;]+/).map((s) => s.replace(/^mailto:/i, '').trim()).find((s) => EMAIL.test(s))
  return first?.toLowerCase()
}

export function hostOf(value?: string): string | undefined {
  if (!value) return undefined
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value.trim()).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return undefined
  }
}

export function normalizeUrl(value?: string): string | undefined {
  const host = hostOf(value)
  if (!host || !value) return undefined
  return /^https?:\/\//i.test(value) ? value.trim() : 'https://' + value.trim()
}

/** "Acme Data, LLC" and "ACME DATA LLC" are the same company. */
export function nameKey(name: string) {
  return name.toLowerCase().replace(/\b(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|lp|llp|plc|gmbh)\b\.?/g, '').replace(/[^a-z0-9]+/g, '')
}

export function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
}

/** One record per company: registries often list the same broker, and some list it twice. */
export function mergeBrokers(found: RegistryBroker[]): BrokerRecord[] {
  const byKey = new Map<string, BrokerRecord>()
  const ids = new Set<string>()
  for (const f of found) {
    const key = hostOf(f.website) ?? nameKey(f.name)
    const email = cleanEmail(f.email)
    const domains = [hostOf(f.website), email?.split('@')[1], hostOf(f.privacyUrl)].filter((d): d is string => !!d)
    const existing = byKey.get(key)
    if (existing) {
      existing.email ??= email
      existing.privacyUrl ??= normalizeUrl(f.privacyUrl)
      existing.dba ??= f.dba
      existing.domains = [...new Set([...existing.domains, ...domains])]
      existing.sources = [...new Set([...existing.sources, f.source])]
      existing.stats = { ...f.stats, ...existing.stats }
      continue
    }
    let id = slug(f.dba || f.name) || 'broker'
    for (let n = 2; ids.has(id); n++) id = `${slug(f.dba || f.name)}-${n}`
    ids.add(id)
    byKey.set(key, {
      id, name: f.name, dba: f.dba, website: normalizeUrl(f.website), email, privacyUrl: normalizeUrl(f.privacyUrl),
      domains: [...new Set(domains)], sources: [f.source], stats: f.stats,
    })
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name))
}
