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
//   6. a job that was still running when the profile was deleted (a scan can run for an hour) may write rows and
//      screenshots under the deleted id afterwards. `sweepOrphans` deletes whatever has no profile behind it; it runs
//      a few minutes and two hours after every deletion and once a day (account-tick.ts).
//
// PII is encrypted with one global key (ENCRYPTION_KEY), not per-profile keys, so there is no crypto-shredding: data
// is gone when its rows and files are gone, and from backups when they expire (BACKUP_RETENTION_DAYS, 30).
// Logs carry counts only: no ids, names or addresses.

import { DeleteAccountInput, EXPORTS_PER_HOUR, type AccountDeleted, type FillProof } from '@sepia/contracts'
import { law, type JurisdictionId } from '@sepia/core'
import { isHidden, type DeletionCounts, type StoredMessage } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { plainWhy } from './case-now.ts'
import { subscriptionNotice } from './billing.ts'
import type { Vars } from './tenancy.ts'
import { billingStatus } from './billing.ts'
import { marketingExport } from './marketing.ts'
import { goodbyeMail } from './account-words.ts'
import { accountMail } from './notice-email.ts'
import { noticeExport } from './notices.ts'
import { isReviewProfile } from './review-ids.ts'
import { describeDevice } from './device.ts'
import { sitesOf } from './sites.ts'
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
  // Work that was still running writes under the deleted id after this point: sweep once it has ended.
  for (const minutes of SWEEP_AFTER_MINUTES) await jobs.scheduleSweep(minutes * 60).catch((err) => log.warn('could not schedule the sweep after a deletion', { err }))
  return all
}

/** A running agent turn ends within 15 minutes, a scan within an hour (jobs.ts): one sweep after each. */
const SWEEP_AFTER_MINUTES = [20, 125]

/** Delete rows and files left under profiles that no longer exist. Counts only in the log. */
export async function sweepOrphans(deps: Deps): Promise<{ rows: number; files: number }> {
  const { profileIds, rows } = await deps.store.sweepOrphans()
  let files = 0
  for (const id of profileIds) {
    files += await deps.store.deleteProfileFiles(id).catch(() => 0)
    await deps.jobs.forget(id).catch(() => null)
  }
  if (rows || files) deps.log.info('orphans swept', { profiles: profileIds.length, rows, files })
  return { rows, files }
}

// ───────────────────────────── export ─────────────────────────────

const iso = (ms: number | null | undefined) => (ms == null ? null : new Date(ms).toISOString())
const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n'
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x'

/** Where a form or confirmation link began and ended, and when its button was pressed. */
const proofRow = (p: FillProof | null) =>
  p && { startAddress: p.startUrl, endAddress: p.finalUrl, pageTitle: p.pageTitle, startedAt: iso(p.startedAt), finishedAt: iso(p.finishedAt), buttonPressedAt: iso(p.pressedAt), whatThePageSaid: p.answer, humanCheck: p.humanCheck, httpStatus: p.httpStatus, browser: p.browser }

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

account.json        Your sign-in: the email address you sign in with, your name and picture if you signed in
                    with Google, the devices signed in now (when, which browser or phone, the network address),
                    phones registered for notifications, your plan, the plans access codes gave you, your
                    notification choices, and how far you have read What's new.
profile.json        Your profile: legal name, where you live, phone, your Sepia mailbox, agent status, dates, and
                    which kinds of question you put away.
emails.json         The email addresses brokers may know you by, when each was confirmed, and whether letters
                    list it.
authorization.json  The authorization signed so Sepia may act for you: the exact text that was on screen, the name
                    typed, time, IP address, browser and version. For a dependent, the guardian's signature on
                    their behalf, and the statement that guardian agreed to when adding you. The history lists
                    every signature, replacement and withdrawal.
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
people-search.json  People-search sites: every listing found that may be you (site, link, what it showed, phone
                    numbers on it, why it matched, status), every opt-out attempt and its outcome, every scan and
                    what each site answered, and the details you gave for matching. "searches" lists every single
                    search: the name and place looked for, when it began and ended, the web address it started and
                    ended on, the title of the page, the sentence that decided the outcome, the browser used, and the
                    sha256 of the screenshot, so you can check that a picture is the one that was taken.
                    "listingChecks" is the same for every time a listing's own page was opened, to compare it with you
                    or to see whether it is gone.
people-search/      The screenshots: each listing as found (listings/), each site's results page (results/) and
                    each opt-out attempt (opt-outs/). people-search.json names the file for each.
case.json           The case behind that search, if there is one: "facts" is what Sepia works with about you and
                    where each fact came from (you, or a listing, with the words on its page while they are kept),
                    "work" is every step chosen, by whom, why, and what it gave, and "sentInYourName" is every time
                    something was, or may have been, sent for you.
activity.json       The full activity feed: everything the agent, the system, brokers and you did (${p.counts.events ?? 0}),
                    with the detail stored for each entry.
household.json      Your household membership, if any: household name, plan, your role. Other members' data is
                    never included.
updates.json        Every message Sepia wrote to you about the work, in full, and whether it was emailed.
marketing.json      Product updates: whether they are on, every time you turned them on or off (when, where, the
                    wording you saw, your IP address and browser), and which product emails were sent to you.

What is not in it, because Sepia does not hold it: the content of mail Sepia sent you about your account (sign-in
links, notices), your payment details (they stay with the store you bought from), and anything about other members
of your household.

Dates are ISO 8601 in UTC. Times in .eml files are as sent or received.

Your rights
-----------

You can download this export at most ${EXPORTS_PER_HOUR} times an hour. You can delete your account (and all of
this) from Settings > Your data in the app. Questions: privacy@sepiaprivacy.com.
`
}

/**
 * Every table that holds rows about a profile or a login, and the export file its rows appear in. A table added with
 * a `user_id` or `profile_id` column and no entry here fails the test "the export covers every table that holds a
 * person's data": the export stays "everything Sepia holds" by construction, not by remembering.
 */
export const EXPORT_COVERAGE: Record<string, string> = {
  customers: 'profile.json, emails.json, authorization.json',
  authorization_records: 'authorization.json (history)',
  requests: 'requests.json, requests/',
  messages: 'messages/',
  form_runs: 'form-runs/',
  tasks: 'tasks.json',
  events: 'activity.json',
  push_tokens: 'account.json (notificationDevices)',
  household_members: 'household.json',
  complaints: 'complaints/',
  case_facts: 'case.json (facts)',
  case_fact_links: 'case.json (facts: shownOn, usedToJudge)',
  case_intents: 'case.json (work)',
  case_submissions: 'case.json (sentInYourName)',
  dependent_attestations: 'authorization.json (guardianStatement)',
  people_search_profiles: 'people-search.json (hints)',
  people_search_scans: 'people-search.json (scans)',
  people_search_results: 'people-search.json (siteResults), people-search/results/',
  people_search_attempts: 'people-search.json (searches), people-search/results/',
  people_search_listings: 'people-search.json (listings), people-search/listings/',
  people_search_opt_outs: 'people-search.json (optOuts), people-search/opt-outs/',
  people_search_sightings: 'people-search.json (scans: showed)',
  news_reads: 'account.json (newsReadUpTo)',
  ask_dismissals: 'profile.json (questionsPutAway)',
  entitlements: 'account.json (plan)',
  access_grants: 'account.json (accessCodesUsed)',
  marketing_consents: 'marketing.json',
  marketing_suppressions: 'marketing.json',
  marketing_sends: 'marketing.json',
  session: 'account.json (signedInDevices)',
  account: 'account.json (signInMethods): which sign-in methods are linked, never their tokens',
  // Held, but not about what the person gave or what was done for them:
  billing_events: 'not exported: ids of payment notices already processed, kept only to ignore repeats',
  spend: 'not exported: what the AI work for this profile cost Sepia (amounts, times, which request or site), kept for the spend caps',
  held_turns: 'not exported: which agent runs the operator\'s hold put aside, to queue them again; nothing the person gave',
  customer_updates: 'updates.json',
  customer_update_keys: 'not exported: which updates were already written, so none is sent twice; what they said is in updates.json',
  profile_view_links: 'not exported: only a hash of the private link sent to a managed adult, which cannot be read back',
}

export async function* exportEntries(deps: Deps, profileId: string, dependent: boolean, userId: string = profileId): AsyncGenerator<ZipEntry> {
  const { store } = deps
  const at = Date.now()
  const now = new Date(at)
  const [customer, list, messages, formRuns, tasks, events, membership] = await Promise.all([
    store.getCustomer(profileId),
    store.listRequests(profileId),
    store.listMessages(profileId, { limit: 1_000_000 }),
    store.listAllFormRuns(profileId),
    store.listTasks(profileId),
    store.listEventsWithData(profileId),
    deps.env.mode === 'self' ? Promise.resolve(null) : store.membershipOf(profileId),
  ])
  const counts = { requests: list.length, messages: messages.length, formRuns: formRuns.length, events: events.length }
  const entry = (name: string, data: string | Uint8Array, mtime: Date = now): ZipEntry => ({ name: `sepia-export/${name}`, data, mtime })

  yield entry('README.txt', readme({ name: customer?.legalName ?? null, dependent, at, counts }).replace(/\n/g, '\r\n'))

  // The login itself: only in your own export (a dependent has no login).
  if (!dependent && deps.env.mode !== 'self') {
    const [codes, login, sessions, phones, billing, notices, reads] = await Promise.all([store.listAccessGrants(userId), store.getLoginRecord(userId), store.listSessions(userId), store.listPushTokens(userId), billingStatus(deps, userId, profileId, at), store.getNoticeState(userId), store.newsReadsOf(userId)])
    yield entry(
      'account.json',
      json({
        signInEmail: login?.email ?? null,
        name: login?.name ?? null,
        picture: login?.image ?? null,
        signInMethods: login?.signInMethods ?? [],
        createdAt: iso(login?.createdAt),
        signedInDevices: sessions.map((x) => ({ since: iso(x.createdAt), device: describeDevice(x.userAgent), userAgent: x.userAgent, ip: x.ip })),
        notificationDevices: phones.map((x) => ({ platform: x.platform, token: x.token })),
        plan: { plan: billing.plan, people: billing.people, period: billing.period, status: billing.status, boughtFrom: billing.source === 'code' ? null : billing.source, freeFromCode: billing.source === 'code', expiresAt: iso(billing.expiresAt), willRenew: billing.willRenew, removalIncluded: billing.removal, coveredBy: billing.coveredBy },
        accessCodesUsed: codes.map((g) => ({ plan: g.plan, people: g.people, usedAt: iso(g.startsAt), freeUntil: iso(g.expiresAt), endedEarlyAt: iso(g.revokedAt) })),
        newsReadUpTo: reads.map((r) => ({ whose: r.profileId === userId ? 'your own' : 'somebody you manage', at: iso(r.readTo) })),
        notifications: { emailAboutProgress: !notices.emailOff, howOften: notices.pace ?? 'right', discreet: !!notices.discreet, alertsAboutResults: !!notices.pushResults, timeZone: customer?.timeZone ?? null, emailTrouble: notices.trouble ? { why: notices.trouble.why, since: iso(notices.trouble.at) } : null },
      }),
    )
  }

  // What Sepia wrote to them about the work, in full.
  if (!dependent) yield entry('updates.json', json((await store.listUpdates(userId, 10_000)).map((u) => ({ at: iso(u.at), kind: u.kind, emailed: u.status === 'sent', discreet: u.discreet, message: u.message }))))

  const putAway = await store.dismissedAsks(profileId)
  yield entry(
    'profile.json',
    json({
      legalName: customer?.legalName ?? null,
      jurisdiction: customer?.jurisdiction ?? null,
      law: customer?.jurisdiction ? law(customer.jurisdiction as JurisdictionId).name : null,
      city: customer?.city ?? null,
      region: customer?.region ?? null,
      country: customer?.country ?? null,
      sepiaMailbox: customer?.mailbox ?? null,
      agentStatus: customer?.status ?? null,
      kind: dependent ? 'dependent' : 'own profile',
      createdAt: iso(customer?.createdAt),
      firstLettersApprovedAt: iso(customer?.firstLettersApprovedAt),
      lastAgentRunAt: iso(customer?.lastAgentRunAt),
      nextAgentRunAt: iso(customer?.nextAgentRunAt),
      questionsPutAway: putAway.map((a) => ({ kind: a.key.split(':')[0], since: iso(a.at), until: a.until === null ? 'for good' : iso(a.until) })),
      exportedAt: now.toISOString(),
    }),
  )
  yield entry('emails.json', json((customer?.knownEmails ?? []).map((e) => ({ address: e.address, confirmedAt: iso(e.verifiedAt), listedInLetters: e.letters !== false }))))
  const a = customer?.authorization
  const history = await store.listAuthorizationRecords(profileId)
  // For a dependent: the statement of the adult who acts for them, exactly as it was shown.
  const statement = deps.env.mode === 'self' ? null : await store.getAttestation(profileId)
  yield entry(
    'authorization.json',
    json({
      inForce: a
        ? {
            signedName: a.signedName,
            signedAt: iso(a.signedAt),
            version: a.version,
            ip: a.ip,
            userAgent: a.userAgent,
            ...(a.onBehalfOf ? { signedOnBehalfOf: a.onBehalfOf, relationship: a.relationship ?? null, signedBy: 'guardian' } : {}),
            text: a.text ?? null,
            ...(a.text ? {} : { note: 'Signed before Sepia stored the text with each signature.' }),
          }
        : null,
      withdrawnAt: a ? null : iso(customer?.authorizationRevokedAt),
      ...(statement ? { guardianStatement: { relationship: statement.relationship, version: statement.version, text: statement.text, agreedAt: iso(statement.at), ip: statement.ip } } : {}),
      history: history.map((h) => ({ what: h.kind, at: iso(h.at), version: h.version, ...(h.kind === 'signed' ? { signedName: h.signedName, signedOnBehalfOf: h.onBehalfOf, relationship: h.relationship, ip: h.ip, userAgent: h.userAgent, text: h.text } : {}) })),
      // Kept at the top level too, as before the history was added.
      ...(a ? { signedName: a.signedName, signedAt: iso(a.signedAt), version: a.version, ...(a.onBehalfOf ? { signedOnBehalfOf: a.onBehalfOf, relationship: a.relationship ?? null, signedBy: 'guardian' } : {}) } : {}),
    }),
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
    runs.push({ id: f.id, ref: f.ref, broker: brokerOfRef.get(f.ref) ?? null, at: iso(f.at), outcome: f.outcome, finalUrl: f.finalUrl, notes: f.notes, model: f.model, steps: f.steps, seconds: f.seconds, proof: proofRow(f.proof), screenshot: png ? `form-runs/${f.id}.png` : null })
  }
  yield entry('form-runs/index.json', json(runs))

  yield entry('tasks.json', json(tasks.map((t) => ({ ...t, createdAt: iso(t.createdAt) }))))
  for (const c of await store.listComplaints(profileId)) yield entry(`complaints/${new Date(c.createdAt).toISOString().slice(0, 10)}_${c.status}_${c.id.slice(4, 12)}.txt`, c.document, new Date(c.updatedAt))
  const [listings, optOuts, hints, scanHistory, sightings] = await Promise.all([store.listListings(profileId), store.listOptOutRuns(profileId), store.getSearchHints(profileId), store.listScanHistory(profileId), store.sightings(profileId)])
  const siteName = new Map(sitesOf(profileId).map((x) => [x.id, x.name]))
  // The screenshots first, so the JSON can name the file that exists for each.
  const shot = async function* (key: string | null, name: string, when: number): AsyncGenerator<ZipEntry, string | null> {
    const png = key ? await store.readFile(key) : null
    if (!png) return null
    yield entry(name, png, new Date(when))
    return name
  }
  const listingShot = new Map<string, string | null>()
  for (const l of listings) listingShot.set(l.id, yield* shot(l.screenshotKey, `people-search/listings/${l.id}.png`, l.lastSeenAt))
  const optOutShot = new Map<string, string | null>()
  for (const o of optOuts) optOutShot.set(o.id, yield* shot(o.screenshotKey, `people-search/opt-outs/${o.id}.png`, o.at))
  const resultShot = new Map<string, string | null>()
  for (const r of scanHistory.results) resultShot.set(r.id, yield* shot(r.screenshotKey, `people-search/results/${r.id}_${slug(r.siteId)}.png`, r.at))
  // A result and the search that decided it have one picture between them: it is in the export once.
  const byKey = new Map(scanHistory.results.filter((r) => r.screenshotKey).map((r) => [r.screenshotKey, resultShot.get(r.id) ?? null]))
  const searchShot = new Map<string, string | null>()
  for (const a of scanHistory.attempts) searchShot.set(a.id, byKey.has(a.screenshotKey) ? byKey.get(a.screenshotKey)! : yield* shot(a.screenshotKey, `people-search/results/${a.id}_${slug(a.siteId)}.png`, a.at))
  yield entry(
    'people-search.json',
    json({
      hints,
      listings: listings.map((l) => ({
        site: siteName.get(l.siteId) ?? l.siteId,
        listingUrl: l.listingUrl,
        name: l.name,
        age: l.age,
        locations: l.locations,
        relatives: l.relatives,
        phones: l.phones,
        verdict: l.verdict,
        reasons: l.reasons,
        status: l.status,
        youSaidItIsYou: l.approved,
        comparedWithYou: (l.facts ?? []).map((f) => ({ what: f.kind, effect: f.effect, yours: f.ours, shown: f.shown })),
        // Not shown in the app: the details above say it is somebody else. Deleted by the next scan.
        ruledOutByYourDetails: isHidden(l),
        needs: l.needs,
        firstSeen: iso(l.firstSeenAt),
        lastSeen: iso(l.lastSeenAt),
        screenshot: listingShot.get(l.id) ?? null,
      })),
      optOuts: optOuts.map((o) => ({ listing: listings.find((l) => l.id === o.listingId)?.listingUrl ?? null, kind: o.kind, outcome: o.outcome, dryRun: o.dryRun, notes: o.notes, finalUrl: o.finalUrl, at: iso(o.at), proof: proofRow(o.proof), screenshot: optOutShot.get(o.id) ?? null })),
      scans: scanHistory.scans.map((x) => ({ showed: sightings.filter((y) => y.scanId === x.id).map((y) => ({ site: siteName.get(y.siteId) ?? y.siteId, listing: listings.find((l) => l.id === y.listingId)?.listingUrl ?? null, judged: y.verdict })), startedAt: iso(x.startedAt), finishedAt: iso(x.finishedAt), kind: x.trigger, mode: x.mode, status: x.status, sitesSearched: x.sitesSearched, sitesTotal: x.sitesTotal })),
      siteResults: scanHistory.results.map((r) => ({ site: siteName.get(r.siteId) ?? r.siteId, at: iso(r.at), outcome: r.outcome, why: r.why, listingsRead: r.candidates, notes: r.notes, pageOpened: r.finalUrl, screenshot: resultShot.get(r.id) ?? null })),
      listingChecks: scanHistory.attempts
        .filter((a) => a.listingId)
        .map((a) => ({
          site: siteName.get(a.siteId) ?? a.siteId,
          listing: a.startUrl,
          startedAt: iso(a.startedAt),
          finishedAt: iso(a.finishedAt),
          endAddress: a.finalUrl,
          verdict: a.outcome,
          whatThePageSaid: a.answer,
          notes: a.notes,
          pageText: a.pageLines?.map((x) => x.text) ?? null,
          pageTextSha256: a.pageHash ?? null,
          screenshot: searchShot.get(a.id) ?? null,
          screenshotSha256: a.screenshotSha256,
        })),
      searches: scanHistory.attempts.filter((a) => !a.listingId).map((a) => ({
        site: siteName.get(a.siteId) ?? a.siteId,
        lookedFor: a.label,
        searchedName: a.searchedName,
        nameSentToTheSite: a.nameSent ?? null,
        searchedPlace: a.searchedPlace,
        startedAt: iso(a.startedAt),
        finishedAt: iso(a.finishedAt),
        startAddress: a.startUrl,
        endAddress: a.finalUrl,
        pageTitle: a.pageTitle,
        outcome: a.outcome,
        whatThePageSaid: a.answer,
        why: a.why ?? null,
        httpStatus: a.httpStatus ?? null,
        browser: a.browser,
        ourOwnFailure: a.reason,
        notes: a.notes,
        screenshot: searchShot.get(a.id) ?? null,
        screenshotSha256: a.screenshotSha256,
      })),
    }),
  )
  const [facts, work, submissions] = await Promise.all([store.listFacts(profileId), store.listIntents(profileId), store.listSubmissions(profileId)])
  const factText = new Map(facts.map((f) => [f.id, f.region ? `${f.text}, ${f.region}` : f.text]))
  const listingUrl = new Map(listings.map((l) => [l.id, l.listingUrl]))
  const site = (id: string | null) => (id ? (siteName.get(id) ?? id) : null)
  yield entry(
    'case.json',
    json({
      facts: facts.map((f) => ({
        what: f.kind,
        role: f.role,
        // Empty on a rejected fact: you said it is not yours, so Sepia keeps only a keyed hash to know it again.
        value: factText.get(f.id) ?? null,
        standing: f.standing,
        since: iso(f.createdAt),
        shownOn: f.sources.map((s) => ({ site: site(s.siteId), listing: listingUrl.get(s.listingId) ?? null, wordsOnThePage: s.quote, readAt: iso(s.at) })),
        usedToJudge: f.usedBy.map((id) => listingUrl.get(id) ?? null),
      })),
      work: work.map((w) => ({
        id: w.id,
        partOf: w.parentId,
        what: w.kind,
        goal: w.goal,
        onlyTriedOnPaper: w.shadow,
        site: site(w.siteId),
        listing: w.listingId ? (listingUrl.get(w.listingId) ?? null) : null,
        searchedName: w.nameId ? (factText.get(w.nameId) ?? null) : null,
        searchedPlace: w.cityId ? (factText.get(w.cityId) ?? null) : null,
        chosenBy: w.chosenBy,
        reason: w.reason,
        // As it was written, with the ids in it written out.
        inItsOwnWords: (w.why?.includes('{') ? plainWhy(w.why, { facts: new Map(facts.map((f) => [f.id, f])), siteOfListing: (id) => listings.find((l) => l.id === id)?.siteId ?? null }, null) : null) ?? w.why,
        status: w.status,
        outcome: w.outcome,
        detail: w.detail,
        evidence: w.evidence,
        tries: w.attempts,
        createdAt: iso(w.createdAt),
        finishedAt: iso(w.finishedAt),
      })),
      sentInYourName: submissions.map((s) => ({ what: s.kind, site: site(s.siteId), listing: s.listingId ? (listingUrl.get(s.listingId) ?? null) : null, state: s.state, begunAt: iso(s.begunAt), settledAt: iso(s.settledAt), work: s.intentId, evidence: s.evidence })),
    }),
  )
  yield entry('activity.json', json(events.map((e) => ({ at: iso(e.at), actor: e.actor, kind: e.kind, ref: e.ref, summary: e.summary, ...(e.data != null ? { detail: e.data } : {}) }))))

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
    // The whole file leaves with one tap: the account is told every time (notices.ts), whoever was holding the phone.
    void noticeExport(deps, userId, dependent)

    const chunks = zipStream(exportEntries(deps, profileId, dependent, userId))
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

    // A subscription lives with the store it was bought in, and deleting the account does not cancel it: only the
    // person can. Read it now, while the plan and the address are still on file. Nobody should find out from their
    // card statement: first they confirm they know, with the link to cancel in hand; then they are told again in the
    // answer and by email.
    const entitlement = env.mode === 'self' ? null : await store.getEntitlement(userId)
    const subscription = subscriptionNotice(entitlement, Date.now())
    if (subscription && body.subscriptionAcknowledged !== true) {
      return c.json(
        {
          error: 'subscription_active',
          message: subscription.renews
            ? 'Your plan is set to renew. Deleting your account does not cancel it: cancel it where you bought it first, or confirm you want to delete anyway.'
            : 'A plan you bought is not canceled, and your card can still be charged for it. Deleting your account does not cancel it: cancel it where you bought it first, or confirm you want to delete anyway.',
          managementUrl: subscription.managementUrl,
          source: subscription.store,
          expiresAt: entitlement?.expiresAt ?? null,
        },
        409,
      )
    }
    const login = env.mode === 'self' ? null : await store.getUser(userId)
    const discreet = !!(await store.getNoticeState(userId)).discreet

    for (const d of dependents) await deleteProfileEverywhere(deps, d, { login: false, kind: 'dependent' })
    if (householdToDelete) await store.deleteHousehold(householdToDelete)
    // A member or admin is simply removed from their household (deleteProfile drops the membership row).
    await deleteProfileEverywhere(deps, userId, { login: true, kind: 'account' })
    if (env.mode === 'self') hooks.onLocalUserDeleted()

    if (login?.email && !isReviewProfile(userId)) {
      // The last email this address gets from us. The address was only held in memory for this. A subscription that can
      // still be charged is said even in discreet mode: nobody should find out from a card statement.
      await deps.mail
        .send({
          to: login.email,
          ...accountMail(deps, goodbyeMail({ backupDays: backupRetentionDays(deps), subscription: subscription ? { message: subscription.message, url: subscription.managementUrl ?? null } : null }), discreet && !subscription),
        })
        .catch((err) => deps.log.warn('goodbye email not sent', { err }))
    }

    const out: AccountDeleted = { deleted: true, profiles: 1 + dependents.length, at: Date.now(), backupRetentionDays: backupRetentionDays(deps), ...(subscription ? { subscription: { store: subscription.store, managementUrl: subscription.managementUrl, message: subscription.message } } : {}) }
    return c.json(out)
  })
}
