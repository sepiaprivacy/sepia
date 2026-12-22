// Operator commands for the waitlist (docs/deploy.md "Waitlist"). Addresses are decrypted here, on the operator's
// terminal, and nowhere else.
//
//   pnpm --filter @sepia/api waitlist count                 how many, invited, by plan and by source
//   pnpm --filter @sepia/api waitlist list [n]              the oldest n rows (default 50)
//   pnpm --filter @sepia/api waitlist export <file.csv>     every row as CSV (file created 0600)
//   pnpm --filter @sepia/api waitlist invite <n>            mark the n oldest not yet invited as invited (sends nothing)
//   pnpm --filter @sepia/api waitlist remove <email>        delete one address (a deletion request by email)

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { closeDb, createCipher, createDb, createStore, type WaitlistRecord } from '@sepia/db'
import { loadDotEnv, loadEnv } from './env.ts'

loadDotEnv()
const env = loadEnv(process.env)
const [command, arg] = process.argv.slice(2)

function usage(): never {
  console.error('usage: waitlist count | list [n] | export <file.csv> | invite <n> | remove <email>')
  process.exit(2)
}

const iso = (ms: number | null) => (ms == null ? '' : new Date(ms).toISOString())
/** RFC 4180 quoting, and a leading quote on anything a spreadsheet would run as a formula. */
const cell = (v: string) => {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
const row = (r: WaitlistRecord) => [r.email, r.plan ?? '', r.source ?? '', iso(r.createdAt), iso(r.notifiedAt), iso(r.invitedAt)].map(cell).join(',')
const line = (r: WaitlistRecord) => `${iso(r.createdAt).slice(0, 16).replace('T', ' ')}  ${r.email.padEnd(36)} ${(r.plan ?? '-').padEnd(7)} ${(r.source ?? '-').padEnd(16)} ${r.invitedAt ? `invited ${iso(r.invitedAt).slice(0, 10)}` : ''}`

if (!command) usage()
const positive = (s: string | undefined) => (s && /^\d+$/.test(s) && Number(s) > 0 ? Number(s) : null)

const db = createDb(env.databaseUrl, { max: 2 })
const store = createStore(db, { cipher: createCipher(env.encryptionKey) })
try {
  if (command === 'count') {
    const c = await store.countWaitlist()
    console.log(`${c.total} on the waitlist, ${c.invited} invited, ${c.total - c.invited} waiting`)
    console.log(`by plan:   ${Object.entries(c.byPlan).map(([k, n]) => `${k} ${n}`).join(', ') || '-'}`)
    console.log(`by source: ${Object.entries(c.bySource).map(([k, n]) => `${k} ${n}`).join(', ') || '-'}`)
    console.log(`sign-ups are ${env.waitlistMode === 'on' ? 'closed (WAITLIST_MODE=on)' : 'open (WAITLIST_MODE=off)'}`)
  } else if (command === 'list') {
    const n = arg === undefined ? 50 : positive(arg)
    if (n === null) usage()
    const rows = await store.listWaitlist({ limit: n })
    for (const r of rows) console.log(line(r))
    console.log(`${rows.length} shown, oldest first`)
  } else if (command === 'export') {
    if (!arg) usage()
    // pnpm runs scripts in apps/api; a relative path means the directory the operator typed the command in.
    const path = resolve(process.env.INIT_CWD ?? process.cwd(), arg)
    const rows = await store.listWaitlist()
    const csv = ['email,plan,source,created_at,notified_at,invited_at', ...rows.map(row)].join('\r\n') + '\r\n'
    writeFileSync(path, csv, { mode: 0o600, flag: 'w' })
    console.log(`wrote ${rows.length} rows to ${path}. It holds email addresses in the clear: delete it when you are done.`)
  } else if (command === 'invite') {
    const n = positive(arg)
    if (n === null) usage()
    const rows = await store.markWaitlistInvited(n)
    for (const r of rows) console.log(line(r))
    console.log(`marked ${rows.length} as invited. Nothing was sent: Sepia does not email invitations yet.`)
    console.log('Email them yourself, or wait for the invitation email; open sign-ups first (docs/deploy.md "Waitlist").')
  } else if (command === 'remove') {
    if (!arg?.includes('@')) usage()
    const n = await store.removeFromWaitlist(arg)
    console.log(n ? 'removed from the waitlist' : 'that address is not on the waitlist')
  } else usage()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await closeDb(db)
}
