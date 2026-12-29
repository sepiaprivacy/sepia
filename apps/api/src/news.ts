// What's new: what changed for one profile since this login last looked, newest first, each with its proof, and whether an email or
// an alert already told it. Built from the same record the emails are written from (packages/db updates.ts, notice-facts.ts), so the
// two never tell different stories. docs/customer-updates.md "What's new".
//
// - Every item is a thing that happened: a letter that went out, a reply that was read, a page we opened. Never a plan.
// - Things of one kind on one day are one item, and letters and answers that are new are one for the whole time. What came after the reader's marker is kept apart from what was read, so a twelfth
//   company says "one more", and nothing that was read turns new again.
// - Pages and companies never share a number.

import type { NewsComing, NewsItem, NewsKind, NewsPage, ProofItem } from '@sepia/contracts'
import { readConfig } from '@sepia/agent'
import { STUCK_FOR_GOOD, type StuckReason } from '@sepia/core'
import type { LedgerRow, ProgressRecord, ToldOfProfile } from '@sepia/db'
import { aboutThem } from './about.ts'
import { cardContext, presentTask } from './cards.ts'
import { answerDates, factsOf } from './notice-facts.ts'
import { nextFullScanAt } from './people-search.ts'
import { isMine, loadPages, siteName, storyPath } from './pages.ts'
import { searchList } from './searches.ts'
import { unasked as unaskedSaid } from './stories.ts'
import { addDays, localTime, zoneOf } from './time-zone.ts'
import { STATES, STUCK_LABEL } from './views.ts'
import { companyName, Count, join, num, Num, type Voice } from './voice.ts'
import type { Deps } from './wiring.ts'

/** Cards from before the title said it in plain words. */
const OLD_TITLE = /^(.+) sent a reply your agent could not sort$/
const HOUR = 3_600_000
const DAY = 24 * HOUR
/** What a first visit calls new. */
const FIRST_LOOK_BACK = 7 * DAY

/** One thing that happened, before things of a day are put together. */
interface Fact {
  kind: NewsKind
  /** Two facts with the same id are one. */
  id: string
  at: number
  name: string
  to: string
  /** Where an email could have told it: the list it stands in, and as what. */
  told?: { list: 'gone' | 'deleted' | 'optedOut' | 'noRecord' | 'back'; id: string } | 'counted' | { card: string } | null
  /** Facts that must not be put together have their own. */
  alone?: string
  detail?: string
  proof?: ProofItem
  notMe?: string
  title?: string
  /** Letters: what kind. */
  letter?: string
}

export async function newsPage(deps: Deps, login: string, profileId: string, q: { before?: number | undefined; limit: number }, now = Date.now()): Promise<NewsPage> {
  const { store } = deps
  const [p, record, listings, reader, marker, ledger, keys, tasks, resolved, events] = await Promise.all([
    loadPages(deps, profileId),
    store.progressRecord(profileId),
    store.listListings(profileId),
    store.getCustomer(login),
    store.newsReadTo(login, profileId),
    store.updateLedger(login),
    store.updateKeys(login),
    store.listTasks(profileId),
    store.taskTimes(profileId),
    store.eventsOf(profileId, ['ps_listing_auto_approved', 'ps_opt_out_failed', 'ps_still_listed', 'ps_id_refused', 'request_stuck', 'form_by_letter']),
  ])
  const tz = zoneOf({ timeZone: reader?.timeZone ?? null, jurisdiction: reader?.jurisdiction ?? null, region: reader?.region ?? null }).name
  const readTo = marker ?? Math.max(now - FIRST_LOOK_BACK, p.customer?.createdAt ?? 0)
  const v = p.voice
  const f = factsOf(record, listings, now)
  const mine = new Map(p.records.filter((l) => isMine(l)).map((l) => [l.id, l]))
  const brokerOf = new Map(record.requests.map((r) => [r.ref, r]))
  const company = (ref: string) => companyName(brokerOf.get(ref)?.brokerId)
  const requestPath = (ref: string) => `/request/${ref}`
  const facts: Fact[] = []

  // ── pages of sites ──
  for (const g of record.checkedGone) {
    const l = mine.get(g.listingId)
    if (!l) continue
    // Its picture belongs to the last time it was seen: on a page that came back since, that is not this one.
    const again = record.back.some((b) => b.listingId === g.listingId && b.at > g.at)
    const view = p.listings.get(l.id)
    facts.push({
      kind: 'page_gone', id: `${g.listingId}:${g.at}`, alone: g.listingId, at: g.at, name: siteName(l.siteId), to: storyPath(l.id), told: { list: 'gone', id: g.listingId },
      detail: !again && view?.gone === 'site' ? 'We opened the page and searched the site again.' : 'We opened the page again.',
      proof: { kind: 'page', id: l.id, at: g.at, ref: null, who: siteName(l.siteId), said: 'checked', text: `We opened the page again, and it no longer shows ${v.you}.`, picture: again || !l.screenshotKey ? null : `${deps.env.publicUrl}/api/people-search/listings/${l.id}/screenshot`, after: again ? null : (view?.check?.verdict === 'gone' ? view.check.screenshotUrl : null) },
    })
  }
  for (const b of record.back) {
    const l = mine.get(b.listingId)
    if (!l) continue
    const askedAgain = record.optOuts.find((o) => o.listingId === b.listingId && o.at > b.at)
    facts.push({ kind: 'back', id: b.id, alone: b.id, at: b.at, name: siteName(l.siteId), to: storyPath(l.id), told: { list: 'back', id: b.listingId }, detail: askedAgain ? (localTime(askedAgain.at, tz).day === localTime(b.at, tz).day ? 'We asked again the same day.' : 'We asked again.') : p.works ? 'We ask again.' : '' })
  }
  const auto = new Set(events.filter((e) => e.kind === 'ps_listing_auto_approved').map((e) => String(e.data.listingId)))
  for (const o of record.optOuts) {
    const l = mine.get(o.listingId)
    if (!l) continue
    // Asked again right after it came back: told with that.
    if (record.back.some((b) => b.listingId === o.listingId && o.at > b.at && o.at - b.at < DAY)) continue
    const unasked = auto.has(l.id)
    facts.push({ kind: 'asked', id: `${o.listingId}:${o.at}`, at: o.at, name: siteName(l.siteId), to: storyPath(l.id), told: null, detail: unasked ? unaskedSaid(p) : '', ...(unasked && l.status !== 'removed' ? { notMe: l.id } : {}) })
  }

  // ── companies ──
  // Once a round: the same company writing twice that it deleted somebody said it once.
  const roundsOf = (ref: string) => record.letters.filter((l) => l.ref === ref && l.letter === 'rerequest').map((l) => l.at)
  const said = new Set<string>()
  const LISTS: Partial<Record<string, { kind: NewsKind; list: 'deleted' | 'optedOut' | 'noRecord' }>> = { deleted: { kind: 'deleted', list: 'deleted' }, opted_out: { kind: 'opted_out', list: 'optedOut' }, no_record: { kind: 'no_record', list: 'noRecord' } }
  for (const r of record.replies) {
    const x = LISTS[r.kind]
    const row = brokerOf.get(r.ref)
    if (!row) continue
    const round = roundsOf(r.ref).filter((at) => at <= r.at).length
    if (x && !said.has(`${r.ref}:${r.kind}:${round}`)) {
      said.add(`${r.ref}:${r.kind}:${round}`)
      facts.push({ kind: x.kind, id: r.id, at: r.at, name: company(r.ref), to: requestPath(r.ref), told: { list: x.list, id: r.ref }, proof: { kind: 'reply', id: r.id, at: r.receivedAt, ref: r.ref, who: company(r.ref), said: 'company', text: '' } })
    }
    if (r.kind === 'refused') {
      const back = record.letters.some((l) => l.ref === r.ref && l.letter === 'refusal_response' && l.at >= r.at)
      facts.push({ kind: 'refused', id: r.id, at: r.at, name: company(r.ref), to: requestPath(r.ref), told: null, detail: back ? 'We wrote back.' : '', proof: { kind: 'reply', id: r.id, at: r.receivedAt, ref: r.ref, who: company(r.ref), said: 'company', text: '' } })
    }
    if (r.kind === 'wants_id') {
      const no = record.letters.find((l) => l.ref === r.ref && l.letter === 'refuse_id' && l.at >= r.at)
      if (no) facts.push({ kind: 'id_refused', id: r.id, at: no.at, name: company(r.ref), to: requestPath(r.ref), told: 'counted', proof: { kind: 'reply', id: r.id, at: r.receivedAt, ref: r.ref, who: company(r.ref), said: 'company', text: '' } })
    }
  }
  // Closed on the person's own word (a phone call, a letter by post): there is no reply behind it, and the item says whose word it is.
  for (const r of record.requests) {
    const x = LISTS[r.state]
    if (!x || r.closedAt == null || [...said].some((s) => s.startsWith(`${r.ref}:${r.state}:`))) continue
    facts.push({ kind: x.kind, id: `${r.ref}:${r.closedAt}`, alone: r.ref, at: r.closedAt, name: company(r.ref), to: requestPath(r.ref), told: { list: x.list, id: r.ref }, detail: 'You told us so.' })
  }
  for (const l of record.letters) if (l.letter !== 'refuse_id' && brokerOf.has(l.ref)) facts.push({ kind: 'letters', id: `${l.ref}:${l.at}`, at: l.at, name: company(l.ref), to: requestPath(l.ref), told: 'counted', letter: l.letter })
  for (const r of record.forms) if (brokerOf.has(r.ref)) facts.push({ kind: 'letters', id: r.id, at: r.at, name: company(r.ref), to: requestPath(r.ref), told: 'counted', letter: 'form' })

  // ── what did not work, and what we said no to at a site ──
  for (const e of events) {
    const listing = typeof e.data.listingId === 'string' ? mine.get(e.data.listingId) : undefined
    if (e.kind === 'ps_opt_out_failed' || (e.kind === 'ps_still_listed' && e.data.gaveUp === true)) {
      if (listing) facts.push({ kind: 'failed', id: e.id, alone: e.id, at: e.at, name: siteName(listing.siteId), to: storyPath(listing.id), told: null, title: `The removal at ${siteName(listing.siteId)} did not go through.`, detail: 'It is on our list to fix. There is nothing you need to do.' })
    } else if (e.kind === 'ps_id_refused') {
      if (listing) facts.push({ kind: 'id_refused', id: e.id, at: e.at, name: siteName(listing.siteId), to: storyPath(listing.id), told: null })
    } else if (e.ref && brokerOf.has(e.ref) && (e.kind === 'form_by_letter' || e.kind === 'request_stuck')) {
      const reason = e.data.reason as StuckReason
      facts.push({
        kind: 'failed', id: e.id, alone: e.id, at: e.at, name: company(e.ref), to: requestPath(e.ref), told: null,
        title: e.kind === 'form_by_letter' ? `The web form at ${company(e.ref)} did not go through.` : `We could not finish at ${company(e.ref)}.`,
        detail: e.kind === 'form_by_letter' ? 'We write to the company instead.' : join(STUCK_LABEL[reason] && `${STUCK_LABEL[reason]}.`, STUCK_FOR_GOOD.has(reason) ? 'That one stays open.' : 'It is on our list to fix.'),
      })
    }
  }

  // ── searches ──
  const scans = record.scans.filter((s) => s.status === 'done' && s.finishedAt != null && s.trigger !== 'retry')
  for (const s of await searchList(deps, p, scans, now)) {
    if (!s.finishedAt || !s.sites) continue
    facts.push({ kind: 'search', id: s.id, alone: s.id, at: s.finishedAt, name: '', to: `/search/${s.id}`, told: null, title: `We searched ${Count(s.sites, 'site').toLowerCase()}.`, detail: join(s.answered ? `${Num(s.answered)} answered.` : 'None of them answered.', s.pages > 0 ? `${Count(s.pages, 'page')} showed ${v.you}${s.newPages > 0 && s.newPages < s.pages ? `, ${num(s.newPages)} of them new` : ''}.` : s.answered > 0 && `None of those showed ${v.you}.`, s.maybe > 0 && `${Num(s.maybe)} may be ${v.you}.`) })
  }

  // ── questions ──
  const ctx = tasks.some((t) => t.status === 'open') ? await cardContext(deps, profileId) : null
  for (const t of tasks) {
    if (t.kind === 'approve_first_letters' || t.status === 'dismissed') continue
    const shown = t.status === 'open' && ctx ? await presentTask(deps, profileId, t, ctx) : { ...t, title: aboutThem(t.title.replace(OLD_TITLE, 'We could not tell what $1 means.'), v.name) }
    facts.push({ kind: 'question', id: t.id, ...(t.status === 'open' ? {} : { alone: t.id }), at: t.createdAt, name: shown.title, to: `/task/${t.id}`, told: { card: t.id }, title: shown.title, detail: t.status === 'open' ? 'It waits for you.' : resolved.get(t.id) ? 'You answered it.' : '' })
  }

  const emailed = [...ledger].filter((u) => u.status === 'sent').sort((a, b) => a.at - b.at)
  const items = [...group(facts, tz, readTo, v, record).map((g) => finish(g, emailed, keys, profileId, f.record)), ...ours(ledger, login === profileId)]
    .map((i) => ({ ...i, unread: i.at > readTo }))
    .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
  const rest = q.before ? items.filter((i) => i.at < q.before!) : items
  let page = rest.slice(0, q.limit)
  // Things of the same moment stay on one page: the next one asks for what is older than the last.
  while (page.length < rest.length && rest[page.length]!.at === page.at(-1)!.at) page = rest.slice(0, page.length + 1)
  // The company's own words, for the page that is shown only.
  const quoted = await Promise.all(page.map(async (i) => (i.proof?.kind === 'reply' ? { ...i, proof: { ...i.proof, quote: (await store.getMessage(profileId, i.proof.id))?.quote || null } } : i)))
  return {
    readTo,
    first: marker == null,
    unread: items.filter((i) => i.unread).length,
    items: quoted,
    before: page.length < rest.length ? page.at(-1)!.at : null,
    coming: q.before ? [] : await comingUp(deps, p, record, tz, now),
  }

  async function comingUp(deps: Deps, p: Awaited<ReturnType<typeof loadPages>>, record: ProgressRecord, tz: string, now: number): Promise<NewsComing[]> {
    const due = answerDates(f, now, tz)[0]
    const search = await nextFullScanAt(deps, profileId)
    const access = p.removal && p.customer?.status !== 'paused'
    const left = record.requests.filter((r) => STATES[r.state]?.standing === 'queued' && r.channel === 'email').length
    const config = readConfig(deps.env.raw)
    const letters = left > 0 && config.lettersPerDay > 0 && p.works && p.customer?.firstLettersApprovedAt != null && !(await deps.outbound.lettersWait())
    return [
      ...(due ? [{ kind: 'answers' as const, day: due.day, count: due.count }] : []),
      ...(letters && !due ? [{ kind: 'letters' as const, left, lastDay: addDays(localTime(now, tz).day, Math.ceil(left / config.lettersPerDay)) }] : []),
      ...(access && search != null && search > now ? [{ kind: 'search' as const, at: search }] : []),
    ]
  }
}

/** Kinds that stand once for the whole time since somebody last looked. */
const WHOLE: ReadonlySet<NewsKind> = new Set(['letters', 'deleted', 'no_record', 'opted_out'])

interface Group {
  kind: NewsKind
  id: string
  facts: Fact[]
  title: string
  detail: string
}

function group(facts: readonly Fact[], tz: string, readTo: number, v: Voice, record: ProgressRecord): Group[] {
  const by = new Map<string, Fact[]>()
  const seen = new Set<string>()
  for (const x of [...facts].sort((a, b) => a.at - b.at)) {
    if (seen.has(`${x.kind}|${x.id}`)) continue
    seen.add(`${x.kind}|${x.id}`)
    // What is new of these is one thing, however many days it took. What was read stays by its day.
    const whole = x.at > readTo && WHOLE.has(x.kind)
    const key = whole && !x.alone ? `${x.kind}|new` : x.alone ? `${x.kind}|${x.alone}|${x.id}` : `${x.kind}|${localTime(x.at, tz).day}|${x.at > readTo ? 'new' : 'read'}`
    by.set(key, [...(by.get(key) ?? []), x])
  }
  const firstLetter = record.letters[0]?.at
  return [...by.values()].map((xs) => {
    const { kind } = xs[0]!
    return { kind, id: `${kind}:${localTime(xs[0]!.at, tz).day}:${xs[0]!.id}`, facts: xs, ...words(kind, xs, v, firstLetter != null && localTime(firstLetter, tz).day === localTime(xs[0]!.at, tz).day) }
  })
}

function words(kind: NewsKind, xs: readonly Fact[], v: Voice, firstDay: boolean): { title: string; detail: string } {
  const n = xs.length
  const x = xs[0]!
  const one = n === 1
  const own = one ? (x.detail ?? '') : ''
  switch (kind) {
    case 'page_gone': return { title: `${x.name} no longer shows ${v.you}.`, detail: own }
    case 'back': return { title: `${x.name} shows ${v.you} again.`, detail: own }
    case 'deleted': return { title: one ? `${x.name} says it deleted ${v.you}.` : `${Count(n, 'company', 'companies')} say they deleted ${v.you}.`, detail: own }
    case 'no_record': return { title: one ? `${x.name} says it has nothing on ${v.you}.` : `${Count(n, 'company', 'companies')} say they have nothing on ${v.you}.`, detail: join(own, 'We do not count that as a deletion.') }
    case 'opted_out': return { title: one ? `${x.name} stopped selling ${v.your} data.` : `${Count(n, 'company', 'companies')} stopped selling ${v.your} data.`, detail: join(own, `${one ? 'It' : 'They'} did not say that ${one ? 'it' : 'they'} deleted it.`) }
    case 'id_refused': return { title: `${one ? x.name : Num(n)} asked for ${v.your} ID. We said no.`, detail: '' }
    case 'refused': return { title: one ? `${x.name} refused.` : `${Count(n, 'company', 'companies')} refused.`, detail: one ? own : xs.every((y) => y.detail) ? 'We wrote back to each.' : '' }
    case 'asked': return { title: one ? `We asked ${x.name} to take ${v.you} down.` : `We asked for ${Count(n, 'page').toLowerCase()} to be taken down.`, detail: one ? own : xs.every((y) => y.notMe) ? 'Nobody asked first: we were sure of each.' : '' }
    case 'letters': {
      const forms = xs.filter((y) => y.letter === 'form').length
      const chased = xs.filter((y) => y.letter === 'reminder' || y.letter === 'final_notice').length
      const letters = n - forms
      return {
        title: letters ? `${Num(letters)} ${firstDay ? '' : 'more '}${letters === 1 ? 'letter' : 'letters'} went out.` : `${Count(forms, 'web form')} went through.`,
        detail: join(chased > 0 && (chased === letters ? (chased === 1 ? 'It is a reminder.' : 'They are reminders.') : `${Num(chased)} of them ${chased === 1 ? 'is a reminder' : 'are reminders'}.`), letters > 0 && forms > 0 && `${Count(forms, 'web form')} went through too.`, forms > 0 && `${forms === 1 ? 'The page' : 'Each page'} confirmed that it arrived.`),
      }
    }
    case 'question': return one ? { title: x.title!, detail: own } : { title: `${Count(n, 'question')} for you.`, detail: 'They wait for you.' }
    default: return { title: x.title ?? '', detail: own }
  }
}

/** Did one message really tell all of it? Only then the item says so. */
function tellsAll(u: LedgerRow, xs: readonly Fact[], profileId: string): boolean {
  const t: ToldOfProfile | undefined = u.told.profiles?.[profileId]
  return xs.every((x) => {
    if (!x.told || u.at < x.at - HOUR) return false
    if (x.told === 'counted') return t?.upTo != null && t.upTo >= x.at
    if ('card' in x.told) return u.told.cards?.[x.told.card] != null
    const { list, id } = x.told
    return !!t?.[list]?.some((token) => token.slice(0, token.lastIndexOf('@')) === id && Math.abs(Number(token.slice(token.lastIndexOf('@') + 1)) - x.at) < DAY)
  })
}

const RESULT_MAILS = new Set(['audit_ready', 'first_deletion', 'first_gone', 'last_gone'])

function finish(g: Group, emailed: readonly LedgerRow[], keys: ReadonlySet<string>, profileId: string, record: ProgressRecord): NewsItem {
  const newest = [...g.facts].reverse()
  const top = newest[0]!
  const first = record.scans.find((s) => s.status === 'done')
  const mail = g.kind === 'search' ? (first && g.facts[0]!.id === first.id ? emailed.find((u) => u.kind === 'audit_ready' && u.at >= top.at - HOUR) : undefined) : emailed.find((u) => tellsAll(u, g.facts, profileId))
  const card = g.facts.some((x) => x.told && typeof x.told === 'object' && 'card' in x.told && keys.has(`push:card:${x.told.card}`))
  return {
    id: g.id,
    at: top.at,
    from: g.facts[0]!.at,
    kind: g.kind,
    n: g.facts.length,
    unread: false,
    title: g.title,
    detail: g.detail,
    about: g.kind === 'letters' || g.kind === 'search' ? [] : newest.map((x) => ({ name: x.name, to: x.to })),
    proof: newest.find((x) => x.proof)?.proof ?? null,
    to: g.kind === 'letters' ? (g.facts.length === 1 ? top.to : '/reports?show=companies') : g.kind === 'question' && g.facts.length > 1 ? '/help-us' : g.facts.length === 1 ? top.to : g.kind === 'asked' ? '/reports?show=sites' : '/reports?show=companies',
    email: mail ? { id: mail.id, at: mail.at, discreet: mail.discreet } : null,
    alerted: card || (!!mail && RESULT_MAILS.has(mail.kind) && keys.has(`push:result:${mail.day}`)),
    notMe: g.facts.length === 1 ? (top.notMe ?? null) : null,
  }
}

const STOPPED: Record<string, [title: string, detail: string]> = {
  hold: ['Our letters have stopped for now.', 'This is on our side. They go out by themselves when it starts again.'],
  limit: ['Part of the work is waiting.', 'Letters and dates carry on. The rest starts again by itself.'],
  browser: ['Our web forms have stopped for now.', 'This is on our side. We try again every day.'],
}
const AGAIN: Record<string, string> = { hold: 'Our letters go out again.', limit: 'The part of the work that was waiting has started again.', browser: 'Our web forms work again.' }

/** What we told them about our own side: the messages are the record. They are about the login's own work. */
function ours(ledger: readonly LedgerRow[], own: boolean): NewsItem[] {
  if (!own) return []
  return ledger.flatMap((u) =>
    u.status !== 'sent' && u.status !== 'kept' ? [] : Object.keys(u.told.ours ?? {}).flatMap((key): NewsItem[] => {
      const cause = key.replace(/:again$/, '')
      const [title, detail] = key.endsWith(':again') ? [AGAIN[cause], ''] : (STOPPED[cause] ?? [undefined, ''])
      return title ? [{ id: `ours:${key}:${u.id}`, at: u.at, from: u.at, kind: 'ours', n: 1, unread: false, title, detail: detail!, about: [], proof: null, to: '/whats-new', email: u.status === 'sent' ? { id: u.id, at: u.at, discreet: u.discreet } : null, alerted: false, notMe: null }] : []
    }),
  )
}
