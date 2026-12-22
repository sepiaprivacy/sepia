// "Your data": export (GET /api/account/export) and permanent deletion (DELETE /api/account, and the guardian's
// DELETE /api/household/members/:profileId?purge=1 in household.ts). contracts ACCOUNT_ROUTES.
//
// Export acts on the request's profile (tenancy.ts: your own, or a dependent you manage). Deletion of an account acts
// on the signed-in login's own profile only. Both go through `deleteProfileEverywhere`, the one deletion routine:
//
//   1. mark the profile `deleting`: no agent turn or scan starts for it, one that is running stops at its next step,
//      and the store refuses every write under its id (ProfileGoneError), so work that was running when the person
//      pressed delete leaves nothing behind
//   2. delete its pg-boss jobs (queued, scheduled wake-ups, finished); wait for a running turn to end
//   3. delete its files (raw mail, screenshots) for good, every S3 version included
//   4. one transaction: every row keyed by the profile, its household membership, the login (sessions and accounts
//      cascade) and pending magic links; references to the id in other rows scrubbed; the mailbox tombstoned (an
//      HMAC of the address only) so its mail is dropped and the address is never handed to someone else; a count-only
//      row in deletion_log
//   5. delete jobs again, in case something enqueued one in between
//
// PII is encrypted with one global key (ENCRYPTION_KEY), not per-profile keys, so there is no crypto-shredding: data
// is gone when its rows and files are gone, and from backups when they expire (BACKUP_RETENTION_DAYS, 30).
// Logs carry counts only: no ids, names or addresses.

import { DeleteAccountInput, EXPORTS_PER_HOUR, type AccountDeleted } from '@sepia/contracts'
import { law, type JurisdictionId } from '@sepia/core'
import type { DeletionCounts, StoredMessage } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { subscriptionNotice } from './billing.ts'
import type { Vars } from './tenancy.ts'
import { marketingExport } from './marketing.ts'
import { BROKERS, toRow } from './views.ts'
import type { Deps } from './wiring.ts'
import { zipStream, type ZipEntry } from './zip.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

/** How long a deleted mailbox's address stays reserved (mail to it dropped, never re-provisioned). */
export const TOMBSTONE_DAYS = 365
const HOUR = 3_600_000

export const backupRetentionDays = (deps: Deps) => Number(deps.env.raw.BACKUP_RETENTION_DAYS) || 30

// ───────────────────────────── deletion ─────────────────────────────

export async function deleteProfileEverywhere(deps: Deps, profileId: string, opts: { login: boolean; kind: 'account' | 'dependent' }): Promise<DeletionCounts> {
  const { store, jobs, log } = deps
  const customer = await store.getCustomer(profileId)
  if (customer && customer.status !== 'deleting') await store.updateCustomer(profileId, { status: 'deleting' })

  // Running work is cancelled first: a turn or scan checks before each step and stops. Give it time to notice. A
  // browser run already on a page cannot be recalled (up to five minutes); whatever it returns is not stored.
  let jobsDeleted = 0
  const until = Date.now() + 30_000
  for (;;) {
    const r = await jobs.forget(profileId)
    jobsDeleted += r.deleted
    if (!r.active || Date.now() > until) {
      if (r.active) log.warn('deleting while a job is still finishing its last step; nothing it writes is stored', { kind: opts.kind })
      break
    }
    await new Promise((res) => setTimeout(res, 250))
  }

  const files = await store.deleteProfileFiles(profileId)
  const counts = await store.deleteProfile(profileId, { login: opts.login, kind: opts.kind, tombstoneDays: deps.env.mode === 'self' ? 0 : TOMBSTONE_DAYS })
  // Mail that arrived between the file sweep and the transaction may have left a raw file behind: sweep again.
  const late = await store.deleteProfileFiles(profileId)
  jobsDeleted += (await jobs.forget(profileId)).deleted
  const all = { ...counts, files: files + late, jobs: jobsDeleted }
  log.info('profile deleted', { kind: opts.kind, counts: all })
  return all
}

// ───────────────────────────── export ─────────────────────────────

const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(ms).toISOString())
const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n'
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x'

/** RFC 2047 for a header value that is not plain ASCII. */
const header = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`)
const angle = (id: string) => (id.startsWith('<') ? id : `<${id}>`)

/** Outgoing letters keep no raw copy: rebuild a standard message from what was stored. */
function rebuildEml(m: StoredMessage): string {
  const lines = [
    `From: ${header(m.from)}`,
    `To: ${header(m.to)}`,
    `Subject: ${header(m.subject)}`,
    `Date: ${new Date(m.at).toUTCString()}`,
    `Message-ID: ${angle(m.messageId)}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${angle(m.inReplyTo)}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    'X-Sepia-Export: rebuilt from the stored letter (Sepia keeps the text, not a raw copy, of mail it sends)',
  ]
  return lines.join('\r\n') + '\r\n\r\n' + m.text.replace(/\r?\n/g, '\r\n') + '\r\n'
}

function readme(p: { name: string | null; dependent: boolean; at: number; counts: Record<string, number> }): string {
  const who = p.dependent ? `${p.name ?? 'this person'} (a profile you manage)` : (p.name ?? 'you')
  return `Sepia Privacy: data export
==========================

Everything Sepia holds about ${who}, exported ${new Date(p.at).toUTCString()}.

What is in this archive
-----------------------

profile.json        Your profile: legal name, where you live, phone, your Sepia mailbox, agent status, dates.
emails.json         The email addresses brokers may know you by, when each was confirmed, and whether letters
                    list it.
authorization.json  The authorization you signed letting Sepia act for you (name, time, IP, browser, version).
                    For a dependent, the guardian's signature on their behalf.
requests.json       One line per data broker: where the request stands (${p.counts.requests ?? 0} requests).
requests/           One file per request that has history: its timeline (every state change and action, oldest
                    first), the letters and replies in it, and any web forms the agent filled.
messages/           Every letter sent for you and every reply received (${p.counts.messages ?? 0}), as .eml files you
                    can open in any mail program. Replies are the exact message as received. Letters are rebuilt
                    from the stored text (Sepia does not keep a raw copy of mail it sends).
messages/index.txt  The same messages as a readable list (date, direction, broker, subject, file).
form-runs/          Each time the agent filled a broker's web form (${p.counts.formRuns ?? 0}): outcome, notes and the
                    screenshot it took (.png) where there is one.
tasks.json          Questions and cards the agent put in your "Needs you" queue, and your answers.
complaints/         Regulator complaint packets Sepia prepared for you to file, as text files, if there are any.
people-search.json  People-search sites: every listing found that may be you (site, link, what it showed, why it
                    matched, status), every opt-out attempt and its outcome, and the details you gave for matching.
activity.json       The full activity feed: everything the agent, the system, brokers and you did (${p.counts.events ?? 0}).
household.json      Your household membership, if any: household name, plan, your role. Other members' data is
                    never included.
marketing.json      Product updates: whether they are on, every time you turned them on or off (when, where, the
                    wording you saw, your IP address and browser), and which product emails were sent to you.

Dates are ISO 8601 in UTC. Times in .eml files are as sent or received.

Your rights
-----------

You can download this export at most ${EXPORTS_PER_HOUR} times an hour. You can delete your account (and all of
this) from Settings > Your data in the app. Questions: privacy@sepiaprivacy.com.
`
}

export async function* exportEntries(deps: Deps, profileId: string, dependent: boolean): AsyncGenerator<ZipEntry> {
  const { store } = deps
  const at = Date.now()
  const now = new Date(at)
  const [customer, list, messages, formRuns, tasks, events, membership] = await Promise.all([
    store.getCustomer(profileId),
    store.listRequests(profileId),
    store.listMessages(profileId, { limit: 1_000_000 }),
    store.listAllFormRuns(profileId),
    store.listTasks(profileId),
    store.listEvents(profileId, { limit: 1_000_000 }),
    deps.env.mode === 'self' ? Promise.resolve(null) : store.membershipOf(profileId),
  ])
  const counts = { requests: list.length, messages: messages.length, formRuns: formRuns.length, events: events.length }
  const entry = (name: string, data: string | Uint8Array, mtime: Date = now): ZipEntry => ({ name: `sepia-export/${name}`, data, mtime })

  yield entry('README.txt', readme({ name: customer?.legalName ?? null, dependent, at, counts }).replace(/\n/g, '\r\n'))

  yield entry(
    'profile.json',
    json({
      legalName: customer?.legalName ?? null,
      jurisdiction: customer?.jurisdiction ?? null,
      law: customer?.jurisdiction ? law(customer.jurisdiction as JurisdictionId).name : null,
      city: customer?.city ?? null,
      region: customer?.region ?? null,
      country: customer?.country ?? null,
      phone: customer?.phone ?? null,
      sepiaMailbox: customer?.mailbox ?? null,
      agentStatus: customer?.status ?? null,
      kind: dependent ? 'dependent' : 'own profile',
      createdAt: iso(customer?.createdAt),
      firstLettersApprovedAt: iso(customer?.firstLettersApprovedAt),
      lastAgentRunAt: iso(customer?.lastAgentRunAt),
      nextAgentRunAt: iso(customer?.nextAgentRunAt),
      exportedAt: now.toISOString(),
    }),
  )
  yield entry('emails.json', json((customer?.knownEmails ?? []).map((e) => ({ address: e.address, confirmedAt: iso(e.verifiedAt), listedInLetters: e.letters !== false }))))
  const a = customer?.authorization
  yield entry(
    'authorization.json',
    json(
      a
        ? {
            signedName: a.signedName,
            signedAt: iso(a.signedAt),
            version: a.version,
            ip: a.ip,
            userAgent: a.userAgent,
            ...(a.onBehalfOf ? { signedOnBehalfOf: a.onBehalfOf, relationship: a.relationship ?? null, signedBy: 'guardian' } : {}),
          }
        : null,
    ),
  )

  // messages: file names first, so requests/ and the index can point at them
  const fileOf = new Map<string, string>()
  const brokerOfRef = new Map(list.map((r) => [r.ref, BROKERS.get(r.brokerId)?.name ?? r.brokerId]))
  messages.forEach((m, i) => {
    const broker = m.ref ? brokerOfRef.get(m.ref) : undefined
    const name = `${String(i + 1).padStart(4, '0')}_${new Date(m.at).toISOString().slice(0, 10)}_${m.direction === 'out' ? 'sent' : 'received'}_${slug(broker ?? m.ref ?? 'unmatched')}.eml`
    fileOf.set(m.id, `messages/${name}`)
  })

  const rows = list.map((r) => toRow(r, at))
  yield entry(
    'requests.json',
    json(
      list.map((r, i) => ({
        ref: r.ref,
        broker: rows[i]!.broker,
        site: rows[i]!.site,
        status: rows[i]!.label,
        state: r.state,
        channel: r.channel,
        law: law(r.jurisdiction).name,
        escalation: r.escalation,
        sentAt: iso(r.sentAt),
        dueAt: iso(r.dueAt),
        closedAt: iso(r.closedAt),
      })),
    ),
  )
  const byRef = <T extends { ref: string | null }>(xs: T[]) => {
    const m = new Map<string, T[]>()
    for (const x of xs) if (x.ref) m.set(x.ref, [...(m.get(x.ref) ?? []), x])
    return m
  }
  const eventsByRef = byRef(events)
  const messagesByRef = byRef(messages)
  const runsByRef = byRef(formRuns)
  for (const [i, r] of list.entries()) {
    const evs = eventsByRef.get(r.ref) ?? []
    const msgs = messagesByRef.get(r.ref) ?? []
    const runs = runsByRef.get(r.ref) ?? []
    if (!evs.length && !msgs.length && !runs.length && r.state === 'draft') continue // queued, nothing happened yet
    yield entry(
      `requests/${r.ref}_${slug(rows[i]!.broker)}.json`,
      json({
        ref: r.ref,
        broker: rows[i]!.broker,
        status: rows[i]!.label,
        state: r.state,
        timeline: [...evs].sort((x, y) => x.at - y.at).map((e) => ({ at: iso(e.at), actor: e.actor, kind: e.kind, summary: e.summary })),
        messages: msgs.map((m) => ({ at: iso(m.at), direction: m.direction === 'out' ? 'sent' : 'received', subject: m.subject, classifiedAs: m.classifiedAs, file: fileOf.get(m.id) })),
        formRuns: runs.map((f) => ({ at: iso(f.at), outcome: f.outcome, notes: f.notes, screenshot: f.screenshotKey ? `form-runs/${f.id}.png` : null })),
      }),
    )
  }

  const index: string[] = ['Date (UTC)           Direction  Broker / request                Subject', '']
  const indexJson: unknown[] = []
  for (const m of messages) {
    const raw = m.rawKey ? await store.readFile(m.rawKey) : null
    const file = fileOf.get(m.id)!
    yield entry(file, raw ?? rebuildEml(m), new Date(m.at))
    const broker = m.ref ? (brokerOfRef.get(m.ref) ?? m.ref) : '(not matched to a request)'
    index.push(`${new Date(m.at).toISOString().slice(0, 16).replace('T', ' ')}     ${(m.direction === 'out' ? 'sent' : 'received').padEnd(9)}  ${broker.slice(0, 30).padEnd(30)}  ${m.subject}\r\n    ${file}`)
    indexJson.push({
      file,
      at: iso(m.at),
      direction: m.direction === 'out' ? 'sent' : 'received',
      ref: m.ref,
      broker: m.ref ? (brokerOfRef.get(m.ref) ?? null) : null,
      from: m.from,
      to: m.to,
      subject: m.subject,
      verified: m.direction === 'in' ? m.authentic : null,
      classifiedAs: m.classifiedAs,
      quote: m.quote,
      source: raw ? 'raw message as received' : 'rebuilt from stored text',
    })
  }
  yield entry('messages/index.txt', index.join('\r\n') + '\r\n')
  yield entry('messages/index.json', json(indexJson))

  const runs: unknown[] = []
  for (const f of formRuns) {
    const png = f.screenshotKey ? await store.readFile(f.screenshotKey) : null
    if (png) yield entry(`form-runs/${f.id}.png`, png, new Date(f.at))
    runs.push({ id: f.id, ref: f.ref, broker: brokerOfRef.get(f.ref) ?? null, at: iso(f.at), outcome: f.outcome, finalUrl: f.finalUrl, notes: f.notes, model: f.model, steps: f.steps, seconds: f.seconds, screenshot: png ? `form-runs/${f.id}.png` : null })
  }
  yield entry('form-runs/index.json', json(runs))

  yield entry('tasks.json', json(tasks.map((t) => ({ ...t, createdAt: iso(t.createdAt) }))))
  for (const c of await store.listComplaints(profileId)) yield entry(`complaints/${new Date(c.createdAt).toISOString().slice(0, 10)}_${c.status}_${c.id.slice(4, 12)}.txt`, c.document, new Date(c.updatedAt))
  const [listings, optOuts, hints] = await Promise.all([store.listListings(profileId), store.listOptOutRuns(profileId), store.getSearchHints(profileId)])
  yield entry(
    'people-search.json',
    json({
      hints,
      listings: listings.map((l) => ({ site: l.siteId, listingUrl: l.listingUrl, name: l.name, age: l.age, locations: l.locations, relatives: l.relatives, verdict: l.verdict, reasons: l.reasons, status: l.status, needs: l.needs, firstSeen: iso(l.firstSeenAt), lastSeen: iso(l.lastSeenAt) })),
      optOuts: optOuts.map((o) => ({ listing: listings.find((l) => l.id === o.listingId)?.listingUrl ?? null, kind: o.kind, outcome: o.outcome, dryRun: o.dryRun, notes: o.notes, at: iso(o.at) })),
    }),
  )
  yield entry('activity.json', json([...events].sort((x, y) => x.at - y.at).map((e) => ({ at: iso(e.at), actor: e.actor, kind: e.kind, ref: e.ref, summary: e.summary }))))

  let household: unknown = null
  if (membership && membership.status === 'active') {
    const h = await store.getHousehold(membership.householdId)
    const members = h ? await store.listMembers(h.id) : []
    household = {
      name: h?.name ?? null,
      plan: h?.plan ?? null,
      seats: h?.seats ?? null,
      yourRole: membership.role,
      kind: membership.kind,
      relationship: membership.relationship,
      joinedAt: iso(membership.createdAt),
      people: members.filter((m) => m.status === 'active').length,
      note: "Other members' data is private to them and is not part of this export.",
    }
  }
  yield entry('household.json', json(household))
  // Marketing consent is the login's own, never a dependent's (they cannot have any).
  if (!dependent && deps.env.mode !== 'self') yield entry('marketing.json', json(await marketingExport(deps, profileId)))
}

// ───────────────────────────── routes ─────────────────────────────

export function accountRoutes(app: Hono<Vars>, deps: Deps, input: Input, hooks: { onLocalUserDeleted(): void }) {
  const { store, env } = deps

  app.get('/api/account/export', async (c) => {
    const userId = c.get('userId')
    const profileId = c.get('profileId')
    const dependent = profileId !== userId
    if ((await store.countEvents(profileId, 'data_exported', Date.now() - HOUR)) >= EXPORTS_PER_HOUR) {
      c.header('retry-after', '3600')
      return c.json({ error: 'export_rate_limited', message: `You can download your data ${EXPORTS_PER_HOUR} times an hour. Try again later.` }, 429)
    }
    await store.ensureCustomer(profileId)
    await store.addEvent(profileId, { actor: 'user', kind: 'data_exported', ref: null, summary: dependent ? "You exported this profile's data." : 'You exported your data.' })
    deps.log.info('data export', { dependent })

    const chunks = zipStream(exportEntries(deps, profileId, dependent))
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await chunks.next()
          if (done) controller.close()
          else controller.enqueue(value)
        } catch (err) {
          deps.log.error('data export failed', { err })
          controller.error(err)
        }
      },
      async cancel() {
        await chunks.return(undefined)
      },
    })
    const day = new Date().toISOString().slice(0, 10)
    return c.body(stream, 200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="sepia-export-${day}.zip"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
  })

  app.delete('/api/account', async (c) => {
    const userId = c.get('userId')
    const body = await input(c, DeleteAccountInput)

    // Households: deleting the owner would orphan everyone else. Adults (and pending invites) must be removed first;
    // dependents the owner manages, active or already detached, go with the owner when they say so explicitly.
    const dependents: string[] = []
    let householdToDelete: string | null = null
    const membership = env.mode === 'self' ? null : await store.membershipOf(userId)
    if (membership?.role === 'owner') {
      const others = (await store.listMembers(membership.householdId)).filter((m) => m.profileId !== userId && !(m.status === 'invited' && (m.inviteExpiresAt ?? 0) < Date.now()))
      if (others.some((m) => m.kind === 'adult')) {
        return c.json({ error: 'owner_must_transfer_or_remove', message: 'You own a household with other adults or pending invites in it. Remove them (or revoke the invites) first, then delete your account.' }, 409)
      }
      for (const d of await store.listDependents(membership.householdId)) dependents.push(d.profileId)
      if (dependents.length && body.deleteDependents !== true) {
        return c.json(
          {
            error: 'dependents_need_confirmation',
            message: `You manage ${dependents.length === 1 ? 'one person' : `${dependents.length} people`} in your household. Deleting your account permanently deletes their data too. Confirm with deleteDependents: true.`,
            dependents: dependents.length,
          },
          409,
        )
      }
      householdToDelete = membership.householdId
    }

    // A subscription that is still renewing is not cancelled by this, and only the person can cancel it. Read it now,
    // while the plan and the address are still on file; they are told in the answer and by email.
    const subscription = env.mode === 'self' ? null : subscriptionNotice(await store.getEntitlement(userId), Date.now())
    const login = subscription ? await store.getUser(userId) : null

    for (const d of dependents) await deleteProfileEverywhere(deps, d, { login: false, kind: 'dependent' })
    if (householdToDelete) await store.deleteHousehold(householdToDelete)
    // A member or admin is simply removed from their household (deleteProfile drops the membership row).
    await deleteProfileEverywhere(deps, userId, { login: true, kind: 'account' })
    if (env.mode === 'self') hooks.onLocalUserDeleted()

    if (subscription && login?.email) {
      // The last email this address gets from us. The address was only held in memory for this.
      await deps.mail
        .send({
          from: `Sepia Privacy <no-reply@${env.notifyDomain}>`,
          to: login.email,
          subject: 'Your Sepia account is deleted. Your subscription still needs cancelling',
          text: `Your Sepia account and its data are deleted.\n\n${subscription.message}\n\nWe no longer hold your details, so we cannot cancel it for you and will not write to you again.`,
        })
        .catch((err) => deps.log.warn('subscription notice not sent', { err }))
    }

    const out: AccountDeleted = { deleted: true, profiles: 1 + dependents.length, at: Date.now(), backupRetentionDays: backupRetentionDays(deps), ...(subscription ? { subscription } : {}) }
    return c.json(out)
  })
}
