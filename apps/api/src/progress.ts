// The progress page: what was done for one profile, what came of it, the proof behind each number, and every message we
// wrote about it. Also the link that stops updates. docs/customer-updates.md "In the app".
//
// The routes act on the profile of the request (your own, or a dependent you manage; tenancy.ts). Messages belong to
// the login, so a dependent's page shows none. Every number comes from the functions the emails are written with.

import { PROGRESS_PATH, type ProgressReport, type ProgressView, type ProofItem, type UpdateRow } from '@sepia/contracts'
import { readConfig } from '@sepia/agent'
import type { StoredUpdate } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { entitlementOf, isEntitled, removalAccess } from './billing.ts'
import { answerDates, factsOf, markOf, newsLines, newsOf, sitesSeen, type Facts } from './notice-facts.ts'
import * as words from './notice-words.ts'
import { stopUpdates, verifyStopToken } from './notices.ts'
import { nextFullScanAt } from './people-search.ts'
import { getSite } from './sites.ts'
import type { Vars } from './tenancy.ts'
import { addDays, localTime, zoneOf } from './time-zone.ts'
import { BROKERS, STATES, STUCK_LABEL } from './views.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
const PROOF_ITEMS = 12

const rowOf = (u: StoredUpdate): UpdateRow => ({ id: u.id, at: u.at, kind: u.message.kind, subject: u.message.subject, headline: u.message.headline, emailed: u.status === 'sent' })
const nameOf = (brokerId: string) => BROKERS.get(brokerId)?.name ?? 'A company'

/** The time zone of the login: also when they look at a dependent's page. */
async function zone(deps: Deps, userId: string): Promise<string> {
  const c = await deps.store.getCustomer(userId)
  return zoneOf({ timeZone: c?.timeZone ?? null, jurisdiction: c?.jurisdiction ?? null, region: c?.region ?? null }).name
}

async function read(deps: Deps, profileId: string, now: number): Promise<Facts> {
  const [record, listings] = await Promise.all([deps.store.progressRecord(profileId), deps.store.listListings(profileId)])
  return factsOf(record, listings, now)
}

const REPLY_TEXT: Partial<Record<string, string>> = {
  deleted: 'They say they deleted the data.',
  no_record: 'They say they found no record. That is not counted as a deletion.',
  opted_out: 'They say they opted the person out. That is not a deletion.',
  acknowledged: 'They say they have the request.',
  extension: 'They asked for more time.',
  wants_id: 'They asked for ID. We refused in writing.',
  refused: 'They refused.',
  not_a_broker: 'They say they are not a data broker.',
}

/** The newest real things, each openable: letters, replies with the words we rely on, forms, pages we read again. */
async function proofOf(deps: Deps, profileId: string, own: boolean, f: Facts): Promise<ProofItem[]> {
  const brokerOf = new Map(f.record.requests.map((r) => [r.ref, r.brokerId]))
  const who = (ref: string) => nameOf(brokerOf.get(ref) ?? '')
  const idRefused = new Set(f.record.letters.filter((l) => l.letter === 'refuse_id').map((l) => l.ref))
  const base = `${deps.env.publicUrl}/api`
  const items: ProofItem[] = [
    ...f.record.replies.filter((r) => r.kind !== 'auto_reply' && brokerOf.has(r.ref)).map((r) => ({ kind: 'reply' as const, id: r.id, at: r.receivedAt, ref: r.ref, who: who(r.ref), said: 'company' as const, text: r.kind === 'wants_id' && !idRefused.has(r.ref) ? 'They asked for ID. We never send it.' : (REPLY_TEXT[r.kind] ?? 'They wrote back.') })),
    ...f.record.forms.filter((r) => brokerOf.has(r.ref)).map((r) => ({ kind: 'form' as const, id: r.id, at: r.at, ref: r.ref, who: who(r.ref), said: 'checked' as const, text: 'Their web form went through, and the page confirmed it.', picture: `${base}/requests/${encodeURIComponent(r.ref)}/form-runs/${r.id}/screenshot` })),
    ...f.pages.filter((l) => l.status === 'removed' && l.removedAt != null).map((l) => ({ kind: 'page' as const, id: l.id, at: l.removedAt!, ref: null, who: getSite(l.siteId)?.name ?? l.siteId, said: 'checked' as const, text: `We opened the page again. ${own ? 'You are' : 'They are'} no longer on it.`, picture: l.screenshotKey ? `${base}/people-search/listings/${l.id}/screenshot` : null })),
  ]
  // Results first (a deletion in writing, a page we saw gone), then every other answer, then letters. Newest first in each. By date
  // alone the twenty letters of a day would stand above the one reply the person came to read.
  const deletions = new Set(f.record.replies.filter((r) => r.kind === 'deleted').map((r) => r.id))
  const rank = (i: ProofItem) => (i.kind === 'page' || (i.kind === 'reply' && deletions.has(i.id)) ? 0 : 1)
  items.sort((a, b) => rank(a) - rank(b) || b.at - a.at)
  const top = items.slice(0, PROOF_ITEMS)
  if (top.length < PROOF_ITEMS) {
    const sent = (await deps.store.listMessages(profileId, { limit: 60, newestFirst: true })).filter((m) => m.direction === 'out' && m.ref && brokerOf.has(m.ref))
    top.push(...sent.slice(0, PROOF_ITEMS - top.length).map((m) => ({ kind: 'letter' as const, id: m.id, at: m.at, ref: m.ref, who: who(m.ref!), said: null, text: 'A letter that went out.' })))
  }
  return Promise.all(top.map(async (i) => (i.kind === 'reply' ? { ...i, quote: (await deps.store.getMessage(profileId, i.id))?.quote || null } : i)))
}

export async function progressView(deps: Deps, userId: string, profileId: string, now = Date.now()): Promise<ProgressView> {
  const { store, env } = deps
  const own = userId === profileId
  const [tz, f, access, customer, updates, state, held, nextSearchAt] = await Promise.all([
    zone(deps, userId),
    read(deps, profileId, now),
    removalAccess(deps, profileId, now),
    store.getCustomer(profileId),
    own ? store.listUpdates(userId) : [],
    store.getNoticeState(profileId),
    deps.outbound.lettersWait(),
    nextFullScanAt(deps, profileId),
  ])
  const today = localTime(now, tz).day
  // A first visit looks back a week, and never to before there was an account.
  const since = state.progressSeenAt ?? Math.max(now - 7 * DAY, customer?.createdAt ?? 0)
  const config = readConfig(env.raw)
  const perDay = access.period === 'monthly' ? config.lettersPerDayMonthly : config.lettersPerDay
  const left = f.record.requests.filter((r) => STATES[r.state]?.standing === 'queued' && r.channel === 'email').length
  const goingOut = left > 0 && perDay > 0 && access.removal && !held && customer?.status === 'active' && customer.firstLettersApprovedAt != null
  const lastScan = [...f.record.scans].reverse().find((s) => s.status === 'done' && s.finishedAt != null)
  const seen = lastScan ? sitesSeen(f, (r) => r.scanId === lastScan.id).searched : 0
  const onList = f.record.requests.filter((r) => (STATES[r.state]?.standing ?? 'off') !== 'off')
  return {
    generatedAt: now,
    timeZone: tz,
    headline: words.pageHeadline(f),
    standing: f.standing,
    marks: f.marks,
    companies: onList.map((r) => ({ ref: r.ref, name: nameOf(r.brokerId), mark: markOf(r), label: STATES[r.state]!.label })),
    recent: { since, lines: newsLines(newsOf(f, [{ upTo: since }], since, now), own ? 'you' : 'them', true) },
    proof: await proofOf(deps, profileId, own, f),
    next: {
      dates: answerDates(f, now, tz),
      lastSearch: lastScan && seen ? { at: lastScan.finishedAt!, sites: seen } : null,
      nextSearchAt: access.removal && customer?.status !== 'paused' && nextSearchAt != null && nextSearchAt > now ? nextSearchAt : null,
      letters: goingOut ? { left, perDay, lastDay: addDays(today, Math.ceil(left / perDay)) } : null,
    },
    unable: onList.filter((r) => STATES[r.state]!.standing === 'unreachable').map((r) => ({ ref: r.ref, name: nameOf(r.brokerId), label: r.stuckReason ? (STUCK_LABEL[r.stuckReason] ?? STATES[r.state]!.label) : STATES[r.state]!.label })),
    updates: updates.map(rowOf),
    reports: f.firstAt == null ? [] : [...(now >= f.firstAt + 90 * DAY ? (['ninety_days'] as const) : []), ...(now >= f.firstAt + 330 * DAY ? (['year'] as const) : [])],
  }
}

export async function progressReport(deps: Deps, userId: string, profileId: string, kind: ProgressReport['kind'], now = Date.now()): Promise<ProgressReport | null> {
  const [tz, f, access, held, nextSearchAt] = await Promise.all([zone(deps, userId), read(deps, profileId, now), removalAccess(deps, profileId, now), deps.outbound.lettersWait(), nextFullScanAt(deps, profileId)])
  if (f.firstAt == null || now < f.firstAt + (kind === 'year' ? 330 : 90) * DAY) return null
  const from = kind === 'year' ? Math.max(f.firstAt, now - 365 * DAY) : f.firstAt
  const scene: words.Scene = { now, today: localTime(now, tz).day, tz, facts: f, news: newsOf(f, [{ upTo: now }], now, now), dates: answerDates(f, now, tz), others: [], cards: null, held, removal: access.removal, nextSearchAt, before: true }
  const plan = kind === 'year' ? await planEnd(deps, userId, now) : null
  const report = kind === 'year' ? words.year(scene, plan ?? { endsAt: now, renews: false }, from) : words.ninetyDays(scene)
  // The report is the page itself: it needs no button to it, and without a plan there is no plan line.
  const sections = report.sections.filter((s) => plan != null || s.title !== 'Your plan')
  const about = (text: string) => (userId === profileId ? text : text.replace(/\bdeleted you\b/, 'deleted them').replace(/\brecord of you\b/, 'record of them').replace(/\bopted you out\b/, 'opted them out').replace(/\byour ID\b/, 'ID').replace(/\bshowing you\b/, 'showing them').replace(/\byour ID\b/, 'ID').replace(/\byour name\b/, 'their name'))
  const message = { ...report, headline: report.headline.map(about) as [string, string], intro: about(report.intro), button: null, sections: sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, text: about(l.text) })) })) }
  const brokerOf = new Map(f.record.requests.map((r) => [r.ref, r.brokerId]))
  const monthly = new Map<string, ProgressReport['months'][number] & { refs: Set<string> }>()
  const monthOf = (at: number) => {
    const month = localTime(at, tz).day.slice(0, 7)
    const m = monthly.get(month) ?? { month, letters: 0, answered: 0, deleted: 0, pagesGone: 0, refs: new Set<string>() }
    monthly.set(month, m)
    return m
  }
  const inSpan = <T extends { at: number }>(xs: readonly T[]) => xs.filter((x) => x.at >= from)
  for (const l of inSpan(f.record.letters)) monthOf(l.at).letters++
  for (const r of inSpan(f.record.replies)) if (r.kind !== 'auto_reply') monthOf(r.at).refs.add(r.ref)
  const confirmed = inSpan(f.record.replies).filter((r) => r.kind === 'deleted' && brokerOf.has(r.ref))
  for (const r of confirmed) monthOf(r.at).deleted++
  const pages = f.pages.filter((l) => l.status === 'removed' && l.removedAt != null && l.removedAt >= from)
  for (const l of pages) monthOf(l.removedAt!).pagesGone++
  return {
    kind,
    from,
    to: now,
    message,
    confirmations: await Promise.all(confirmed.map(async (r) => ({ ref: r.ref, company: nameOf(brokerOf.get(r.ref)!), at: r.receivedAt, quote: (await deps.store.getMessage(profileId, r.id))?.quote || null }))),
    pages: pages.map((l) => ({ id: l.id, site: getSite(l.siteId)?.name ?? l.siteId, goneAt: l.removedAt! })),
    months: [...monthly.values()].sort((a, b) => (a.month < b.month ? -1 : 1)).map(({ refs, ...m }) => ({ ...m, answered: refs.size })),
  }
}

async function planEnd(deps: Deps, userId: string, now: number): Promise<{ endsAt: number; renews: boolean } | null> {
  const e = deps.env.mode === 'self' ? null : await entitlementOf(deps, userId, now)
  return e && isEntitled(e, now) && e.expiresAt != null ? { endsAt: e.expiresAt, renews: e.willRenew && e.status === 'active' } : null
}

// ───────────── routes ─────────────

export function progressRoutes(app: Hono<Vars>, deps: Deps) {
  app.get('/api/progress', async (c) => c.json(await progressView(deps, c.get('userId'), c.get('profileId'))))
  app.post('/api/progress/seen', async (c) => {
    await deps.store.setNoticeState(c.get('profileId'), { progressSeenAt: Date.now() })
    return c.json({ ok: true })
  })
  // The login's own messages, whatever profile is open: nobody else's id finds anything.
  app.get('/api/progress/updates/:id', async (c) => {
    const u = await deps.store.getUpdate(c.get('userId'), c.req.param('id'))
    return u ? c.json({ ...rowOf(u), message: u.message }) : c.json({ error: 'not_found' }, 404)
  })
  app.get('/api/progress/report/:kind', async (c) => {
    const kind = c.req.param('kind')
    if (kind !== 'ninety_days' && kind !== 'year') return c.json({ error: 'not_found' }, 404)
    const report = await progressReport(deps, c.get('userId'), c.get('profileId'), kind)
    return report ? c.json(report) : c.json({ error: 'too_early', message: kind === 'year' ? 'This report opens about eleven months after your first letter.' : 'This report opens 90 days after your first letter.' }, 409)
  })
}

const page = (title: string, body: string, status: 200 | 400 = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>` +
      `<body style="margin:0;background:#F1EEE7;color:#1F1B18;font-family:'Geist',ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;">` +
      `<main style="max-width:480px;margin:0 auto;padding:18vh 22px 64px;line-height:1.55;text-align:center;"><h1 style="font-weight:500;font-size:34px;line-height:1.08;letter-spacing:-0.025em;margin:0 0 20px;">${title}</h1>${body}</main></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' } },
  )

/**
 * No sign-in: registered before the auth middleware. Opening the link changes nothing, so a mail filter that follows it
 * (or somebody the email was forwarded to) switches nothing off by accident. Pressing the button does, and so does the
 * mail program's own unsubscribe button (RFC 8058: a POST to the same address). The page names nobody.
 */
export function updatesPublicRoutes(app: Hono<Vars>, deps: Deps) {
  const settings = `<a href="${deps.env.appUrl}/settings" style="color:#1F1B18;">Settings</a>`
  const invalid = () => page('This link did not work', `<p>It may have been cut short by your mail program. You can stop these updates in ${settings}.</p>`, 400)
  const login = (c: Context) => verifyStopToken(deps.env.betterAuthSecret, c.req.query('token') ?? '')
  app.get('/api/updates/stop', (c) => {
    if (!login(c)) return invalid()
    return page('Stop these updates?', `<p>We stop writing about the work we do for you. The work goes on, and everything we would have written is in your account.</p><p>Email about signing in, security and your plan still comes.</p><form method="post" style="margin:32px 0;"><button style="border:0;border-radius:4px;background:#1F1B18;color:#F1EEE7;padding:15px 26px;font:13px 'Geist Mono',ui-monospace,Menlo,monospace;text-transform:uppercase;cursor:pointer;">Stop updates</button></form><p>To get fewer, open ${settings}.</p>`)
  })
  app.post('/api/updates/stop', async (c) => {
    const userId = login(c)
    const oneClick = /List-Unsubscribe=One-Click/i.test(await c.req.text())
    if (!userId) return oneClick ? c.json({ error: 'invalid_token' }, 400) : invalid()
    // The same answer for an account that is gone: the link says nothing about whether there is one.
    await stopUpdates(deps, userId)
    return oneClick ? c.json({ ok: true }) : page('Updates are off', `<p>Everything we would have written is in <a href="${deps.env.appUrl}${PROGRESS_PATH}" style="color:#1F1B18;">your account</a>. You can turn them on again in ${settings}.</p>`)
  })
}
