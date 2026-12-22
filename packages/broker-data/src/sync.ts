// Builds the broker list. Run with `pnpm sync:brokers`; add `-- --offline` (or run `pnpm --filter @sepia/broker-data
// import`) to skip the registry download and only redo the merge.
//
// Step 1, registries → data/registry.json. California publishes a CSV anyone can fetch. Oregon and Texas ask programs
// not to scrape their portals: download their exports by hand into data/raw/ (oregon.csv, texas.csv) and they are
// merged too. The site's California numbers come from this file only.
//
// Step 2, import → data/brokers.json. Merges the vendored f-ck_data_brokers files (data/vendor/f-ck_data_brokers,
// MIT, pinned in its README) into the registry rows. Never fetched here or at runtime: update the vendored copy by hand.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mergeBrokers, parseCsv, type BrokerRecord, type RegistryBroker } from './registry.ts'
import { coverageOf, mergeVendor, type VendorData, type VendorEntry, type VendorFixes, type VendorRegional } from './vendor.ts'

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'data')
const VENDOR = join(DATA, 'vendor', 'f-ck_data_brokers')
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
  const res = await fetch(CA_URL, { headers: { 'user-agent': 'sepia registry sync' } })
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

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 1) + '\n')

// ── Step 1: registries ──
if (!process.argv.includes('--offline')) {
  const found = [...(await california()), ...manual('oregon.csv', 'or'), ...manual('texas.csv', 'tx')]
  const rows = mergeBrokers(found)
  write(join(DATA, 'registry.json'), { syncedAt: new Date().toISOString(), count: rows.length, brokers: rows })
  console.log(`registry: ${rows.length} brokers from ${new Set(found.map((f) => f.source)).size} registries`)
}
const registry = json(join(DATA, 'registry.json')) as { syncedAt: string; brokers: BrokerRecord[] }

// ── Step 2: import the vendored dataset ──
const upstream = readFileSync(join(VENDOR, 'README.md'), 'utf8').match(/\b[0-9a-f]{40}\b/)?.[0]
if (!upstream) throw new Error('data/vendor/f-ck_data_brokers/README.md must pin the upstream commit')
const more = json(join(VENDOR, 'more_brokers.json')) as VendorFixes & { regional?: Record<string, VendorRegional> }
const vendor: VendorData = {
  brokers: (json(join(VENDOR, 'brokers.json')) as { brokers: Record<string, VendorEntry> }).brokers,
  regional: more.regional,
  fixes: { dead: more.dead, left_out: more.left_out, found: more.found },
}
const { brokers, report } = mergeVendor(registry.brokers, vendor)
const coverage = coverageOf(brokers)
write(join(DATA, 'brokers.json'), {
  syncedAt: registry.syncedAt,
  sources: { registry: registry.syncedAt, 'f-ck_data_brokers': upstream },
  count: brokers.length,
  coverage,
  brokers,
})

console.log(`import: ${report.vendorEntries} f-ck_data_brokers entries (${report.aliasesCollapsed} same_as aliases collapsed, ${report.leftOut} left out by them)`)
console.log(`  matched ${report.matchedRegistry} registry rows and ${report.matchedVendor} of their own; added ${report.added}; dropped ${report.dropped.length} unreachable`)
console.log(`  removed ${report.deadEmailsRemoved} addresses they found dead; rejected ${report.invalidEmails.length} invalid and ${report.freeMailRemoved} personal free-mail addresses`)
if (report.registryLeftOut.length) console.log(`  on our registry but left out by them (kept, no letters): ${report.registryLeftOut.join('; ')}`)
console.log(`${brokers.length} companies: ${coverage.total} brokers a letter can go to (${coverage.us} for a US resident), ${coverage.registered} on a state registry`)
console.log(`  by kind: ${Object.entries(coverage.byKind).map(([k, n]) => `${k} ${n}`).join(', ')}`)
console.log(`  not written to automatically: ${coverage.business} work-contact lists, ${coverage.excluded} closed or unmatchable, ${coverage.noJurisdiction} covering only places we have no law for`)
console.log(`  by source: ${Object.entries(coverage.bySource).map(([k, n]) => `${k} ${n}`).join(', ')}`)
console.log(`  ${coverage.email} with a privacy email, ${coverage.formOnly} form only`)
