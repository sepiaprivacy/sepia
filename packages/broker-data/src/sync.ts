// Builds data/brokers.json from the official state registries. Run with `pnpm sync:brokers`.
// California publishes a CSV anyone can fetch. Oregon and Texas ask programs not to scrape their portals: download
// their exports by hand into data/raw/ (oregon.csv, texas.csv) and they are merged too.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mergeBrokers, parseCsv, type RegistryBroker } from './registry.ts'

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'data')
const CA_URL = 'https://cppa.ca.gov/data_broker_registry/registry.csv'

function column(header: string[], ...needles: string[]) {
  const i = header.findIndex((h) => needles.every((n) => h.toLowerCase().includes(n.toLowerCase())))
  if (i < 0) throw new Error(`Registry format changed: no column with ${needles.join(' + ')}`)
  return i
}

function num(value: string | undefined) {
  const n = Number(String(value ?? '').replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && String(value ?? '').trim() !== '' ? n : undefined
}

async function california(): Promise<RegistryBroker[]> {
  const res = await fetch(CA_URL, { headers: { 'user-agent': 'broker-hub registry sync' } })
  if (!res.ok) throw new Error(`California registry answered ${res.status}`)
  const [header, ...rows] = parseCsv((await res.text()).replace(/^﻿/, ''))
  if (!header) throw new Error('California registry is empty')
  const c = {
    id: column(header, 'broker id'),
    name: column(header, 'data broker name'),
    dba: column(header, 'doing business as'),
    website: column(header, 'primary website:'),
    email: column(header, 'primary contact email'),
    rights: column(header, 'exercise their ca consumer privacy rights'),
    received: header.findIndex((h) => h === 'Requests to delete - Total requests received'),
    denied: column(header, 'requests to delete', 'denied'),
    median: column(header, 'request to delete', 'median'),
  }
  return rows
    .filter((r) => r[c.name]?.trim())
    .map((r) => ({
      source: 'ca',
      sourceId: r[c.id]?.trim() ?? '',
      name: r[c.name]!.trim(),
      dba: r[c.dba]?.trim() || undefined,
      website: r[c.website]?.trim() || undefined,
      email: r[c.email]?.trim() || undefined,
      privacyUrl: r[c.rights]?.trim() || undefined,
      stats: { deleteRequests: num(r[c.received]), deleteDenied: num(r[c.denied]), deleteMedianDays: num(r[c.median]) },
    }))
}

function manual(file: string, source: string): RegistryBroker[] {
  const path = join(DATA, 'raw', file)
  if (!existsSync(path)) return []
  const [header, ...rows] = parseCsv(readFileSync(path, 'utf8').replace(/^﻿/, ''))
  if (!header) return []
  const find = (...n: string[]) => header.findIndex((h) => n.some((x) => h.toLowerCase().includes(x)))
  const name = find('name'), web = find('website', 'url'), mail = find('email')
  return rows.filter((r) => r[name]?.trim()).map((r) => ({ source, sourceId: '', name: r[name]!.trim(), website: r[web]?.trim() || undefined, email: r[mail]?.trim() || undefined, stats: {} }))
}

const found = [...(await california()), ...manual('oregon.csv', 'or'), ...manual('texas.csv', 'tx')]
const brokers = mergeBrokers(found)
writeFileSync(join(DATA, 'brokers.json'), JSON.stringify({ syncedAt: new Date().toISOString(), count: brokers.length, brokers }, null, 1) + '\n')
const withEmail = brokers.filter((b) => b.email).length
console.log(`${brokers.length} brokers (${withEmail} with a privacy email, ${brokers.length - withEmail} form-only) from ${new Set(found.map((f) => f.source)).size} registries`)
