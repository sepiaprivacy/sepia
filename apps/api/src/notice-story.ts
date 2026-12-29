// One made-up customer, moved through time: every sample email and the picture of the first ninety days are written from
// this one record at its real day, so they agree with each other. The requests go through the real state machine and
// the messages are chosen by the real `dueNow`. Nobody in it exists, and nothing about it was measured: how many
// companies answer, and what, is made up (`FATES`). It also counts how many emails a pace comes to.

import type { Task, UpdateMessage, UpdatePace } from '@sepia/contracts'
import { DAY, newRequest, transition, type Event, type LetterKind, type ReplyKind, type Request, type StuckReason } from '@sepia/core'
import type { Customer, LedgerRow, ListingRecord, NoticeState, ProgressRecord, ToldOfProfile } from '@sepia/db'
import { answerDates, factsOf, newsOf } from './notice-facts.ts'
import { dueNow, type Situation } from './notices.ts'
import type { Scene } from './notice-words.ts'
import { localTime } from './time-zone.ts'

const HOUR = 3_600_000
export const TZ = 'America/Los_Angeles'
/** A Wednesday, 10:00 in Los Angeles: the first letters go out. */
export const START = Date.parse('2027-02-03T18:00:00Z')
const PER_DAY = 20
const PAGES = 17
const POSSIBLE = 4

/** What a company does, of a hundred. Made up for the samples: no real answers were counted. */
type Fate = 'deletes' | 'deletes_late' | 'no_record' | 'opts_out' | 'wants_id' | 'refuses' | 'wants_form' | 'acknowledges' | 'silent' | 'bounces'
const FATES: Record<'usual' | 'silent', [Fate, number][]> = {
  usual: [['deletes', 22], ['deletes_late', 12], ['no_record', 9], ['opts_out', 4], ['wants_id', 3], ['refuses', 3], ['wants_form', 8], ['acknowledges', 12], ['bounces', 2], ['silent', 25]],
  silent: [['no_record', 2], ['acknowledges', 4], ['bounces', 3], ['silent', 91]],
}
/** The same number for the same company every time. */
const chance = (i: number, salt: number) => {
  let x = Math.imul((i + 1) ^ (salt * 0x9e3779b1), 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  return ((x ^ (x >>> 16)) >>> 0) / 2 ** 32
}

interface Moment {
  at: number
  request: Request
  stuckReason: StuckReason | null
}
export interface Person {
  list: number
  history: Map<string, Moment[]>
  record: ProgressRecord
  pages: { listing: ListingRecord; goneAt: number | null; backAt: number | null; goneAgainAt: number | null }[]
}

/** Everything that happens to one person in `days` days. */
export function person(o: { kind?: 'usual' | 'silent'; list?: number; formOnly?: number; pages?: number; days?: number; start?: number; salt?: number } = {}): Person {
  const { kind = 'usual', list = 682, formOnly = 30, pages: pageCount = PAGES, days = 370, start = START, salt = 1 } = o
  const end = start + days * DAY
  const history = new Map<string, Moment[]>()
  const record: ProgressRecord = { requests: [], letters: [], delivered: [], replies: [], forms: [], optOuts: [], checkedGone: [], back: [], scans: [], sites: [], complaints: [], trouble: { limit: null, browser: null } }
  const queue: { at: number; run: () => void }[] = []
  const later = (at: number, run: () => void) => at <= end && queue.push({ at, run })
  const requests = new Map<string, Request>()

  const apply = (ref: string, event: Event, stuckReason: StuckReason | null = null) => {
    const { request, effects } = transition(requests.get(ref)!, event)
    requests.set(ref, request)
    history.get(ref)!.push({ at: event.at, request, stuckReason })
    for (const e of effects) {
      // The agent works a few minutes after what woke it.
      if (e.type === 'send') later(event.at + 5 * 60_000, () => record.letters.push({ ref, at: event.at + 5 * 60_000, letter: e.letter }))
      if (e.type === 'schedule' && !e.wake) later(e.at + HOUR, () => requests.get(ref)!.dueAt === e.at && apply(ref, { type: 'deadline', at: e.at + HOUR }))
    }
  }
  const letter = (ref: string, at: number, letter: LetterKind) => record.letters.push({ ref, at, letter })
  const reply = (ref: string, at: number, kind: ReplyKind) =>
    later(at, () => {
      if (kind !== 'deleted' && ['deleted', 'complaint_ready', 'no_record'].includes(requests.get(ref)!.state)) return
      record.replies.push({ id: `m-${ref}-${record.replies.length}`, ref, kind, at, receivedAt: at })
      apply(ref, { type: 'reply', at, kind })
    })
  const form = (ref: string, at: number, works: boolean, reason: StuckReason) =>
    later(at, () => {
      if (works) record.forms.push({ id: `f-${ref}`, ref, at })
      apply(ref, works ? { type: 'form_submitted', at } : { type: 'stuck', at, reason, canEmail: false }, works ? null : reason)
    })

  const table = FATES[kind]
  for (let i = 0; i < list; i++) {
    const ref = `c-${i}`
    const byForm = i >= list - formOnly
    requests.set(ref, newRequest(ref, `made-up-${i}`, 'us-ca', byForm ? 'form' : 'email'))
    history.set(ref, [{ at: start - DAY, request: requests.get(ref)!, stuckReason: null }])
    const r = (n: number) => chance(i, salt * 100 + n)
    if (byForm) {
      form(ref, start + (Math.floor((i - (list - formOnly)) / 5) + 1) * DAY + 3 * HOUR, r(1) > 0.35, r(2) > 0.5 ? 'form_failing' : 'id_demanded')
      continue
    }
    const sent = start + Math.floor(i / PER_DAY) * DAY + (i % PER_DAY) * 3_000
    later(sent, () => {
      letter(ref, sent, 'request')
      apply(ref, { type: 'sent', at: sent })
      if (r(3) < 0.94) later(sent + 60_000, () => record.delivered.push({ ref, at: sent + 60_000 }))
    })
    const pick = r(4) * table.reduce((n, [, w]) => n + w, 0)
    let sum = 0
    const fate = table.find(([, w]) => (sum += w) > pick)![0]
    // Business hours, a day or more after the letter.
    const after = (from: number, d: number, n: number) => from + Math.floor(d) * DAY + Math.floor(r(n) * 7) * HOUR
    const first = after(sent, 1 + r(5) * 4, 6)
    if (fate === 'deletes') {
      if (r(7) < 0.4) reply(ref, first, 'acknowledged')
      reply(ref, after(sent, 3 + r(8) ** 1.4 * 38, 9), 'deleted')
    } else if (fate === 'deletes_late') {
      if (r(7) < 0.5) reply(ref, first, 'acknowledged')
      reply(ref, after(sent, 47 + r(8) * 20, 9), 'deleted')
    } else if (fate === 'no_record') reply(ref, after(sent, 2 + r(8) * 30, 9), 'no_record')
    else if (fate === 'opts_out') {
      reply(ref, first + 3 * DAY, 'opted_out')
      reply(ref, first + 12 * DAY, 'opted_out')
    } else if (fate === 'wants_id') {
      reply(ref, first, 'wants_id')
      if (r(8) < 0.5) reply(ref, first + 25 * DAY, 'deleted')
    } else if (fate === 'refuses') {
      reply(ref, first + 4 * DAY, 'refused')
      if (r(8) < 0.6) reply(ref, first + 15 * DAY, 'refused')
    } else if (fate === 'wants_form') {
      reply(ref, first, 'wants_form')
      later(first + 2 * DAY, () => {
        const at = first + 2 * DAY
        const works = r(8) < 0.7
        if (works) record.forms.push({ id: `f-${ref}`, ref, at })
        apply(ref, works ? { type: 'form_submitted', at } : { type: 'stuck', at, reason: 'form_failing', canEmail: true })
      })
      if (r(10) < 0.5) reply(ref, first + 20 * DAY, 'deleted')
    } else if (fate === 'acknowledges') reply(ref, first, 'acknowledged')
    else if (fate === 'bounces') later(sent + 2 * HOUR, () => apply(ref, { type: 'bounced', at: sent + 2 * HOUR, hasForm: false }))
    else if (r(7) < 0.3) reply(ref, sent + 60_000, 'auto_reply')
  }
  queue.sort((a, b) => a.at - b.at)
  while (queue.length) {
    const next = queue.reduce((m, q, i) => (q.at < queue[m]!.at ? i : m), 0)
    queue.splice(next, 1)[0]!.run()
  }
  for (const xs of [record.letters, record.delivered, record.replies, record.forms]) xs.sort((a, b) => a.at - b.at)

  // People-search: seventeen pages, two opt-outs a day, and each page read again when its site's turn comes.
  const scan = (id: string, at: number, trigger: string, sites: number) => {
    record.scans.push({ id, trigger, status: 'done', sitesTotal: sites, sitesSearched: sites, startedAt: at - 2 * HOUR, finishedAt: at })
    for (let i = 0; i < sites; i++) record.sites.push({ siteId: `site-${i}`, scanId: id, outcome: i % 7 === 6 ? 'blocked' : i % 2 ? 'none' : 'found', at })
  }
  scan('audit', start - DAY, 'audit', 14)
  const reads = [31, 38, 45, 62, 69, 93, 123, 214, 304]
  for (const d of reads) scan(`scan-${d}`, start + d * DAY + 2 * HOUR, 'scheduled', 14)
  const pages: Person['pages'] = Array.from({ length: pageCount }, (_, i) => {
    const asked = start + (1 + Math.floor(i / 2)) * DAY + 4 * HOUR
    record.optOuts.push({ listingId: `page-${i}`, at: asked })
    // One on the first reading, then more. One comes back, and the last one takes until the winter.
    const read = kind === 'silent' ? null : i === pageCount - 1 ? 304 : [31, 38, 38, 38, 45, 45, 45, 62, 62, 62, 69, 69, 93, 93, 93, 93][i % 16]!
    const goneAt = read ? start + read * DAY + 2 * HOUR : null
    const backAt = i === 4 && goneAt ? start + 123 * DAY + 2 * HOUR : null
    const goneAgainAt = backAt ? start + 214 * DAY + 2 * HOUR : null
    if (goneAt) record.checkedGone.push({ listingId: `page-${i}`, at: goneAt })
    if (backAt) {
      record.back.push({ id: `back-${i}`, listingId: `page-${i}`, at: backAt })
      record.optOuts.push({ listingId: `page-${i}`, at: backAt + 3 * HOUR })
      record.checkedGone.push({ listingId: `page-${i}`, at: goneAgainAt! })
    }
    return { listing: { id: `page-${i}`, siteId: `site-${i % 14}`, verdict: 'match', approved: true, firstSeenAt: start - DAY, screenshotKey: 'x' } as unknown as ListingRecord, goneAt, backAt, goneAgainAt }
  })
  return { list, history, record, pages }
}

const until = <T extends { at: number }>(xs: readonly T[], now: number) => xs.filter((x) => x.at <= now)

/** The database as it stood at a moment. */
export function recordAt(p: Person, now: number): { record: ProgressRecord; listings: ListingRecord[] } {
  const r = p.record
  return {
    record: {
      ...r,
      requests: [...p.history].map(([ref, moments]) => {
        const m = [...moments].reverse().find((x) => x.at <= now) ?? moments[0]!
        const q = m.request
        return { ref, brokerId: q.brokerId, state: q.state, channel: q.channel, sentAt: q.sentAt ?? null, dueAt: q.dueAt ?? null, closedAt: q.closedAt ?? null, stuckReason: m.stuckReason, updatedAt: m.at }
      }),
      letters: until(r.letters, now), delivered: until(r.delivered, now), replies: until(r.replies, now), forms: until(r.forms, now), optOuts: until(r.optOuts, now), checkedGone: until(r.checkedGone, now), back: until(r.back, now), sites: until(r.sites, now),
      scans: r.scans.filter((s) => s.finishedAt! <= now),
    },
    listings: p.pages.map(({ listing, goneAt, backAt, goneAgainAt }) => {
      const at = goneAgainAt && goneAgainAt <= now ? goneAgainAt : backAt && backAt <= now ? null : goneAt && goneAt <= now ? goneAt : null
      return { ...listing, status: at ? 'removed' : backAt && backAt <= now ? 'reappeared' : 'submitted', removedAt: at } as ListingRecord
    }),
  }
}

/** The scene of a day: what a message written then is made from. `since`: the day of the last one before it. */
export function sceneAt(p: Person, day: number, since: number, over: Partial<Scene> = {}): Scene {
  const now = START + day * DAY - 110 * 60_000 // ten past eight in the morning
  const { record, listings } = recordAt(p, now)
  const facts = factsOf(record, listings, now)
  const from = START + since * DAY - 110 * 60_000
  // What was told before is all that had happened by then.
  const before = newsOf(factsOf(...factsArgs(p, from)), [], 0, from)
  const told: ToldOfProfile[] = [{ upTo: from, deleted: before.deleted, gone: before.gone, back: before.back, optedOut: before.optedOut, noRecord: before.noRecord }]
  return { now, today: localTime(now, TZ).day, tz: TZ, facts, news: newsOf(facts, told, 0, now), dates: answerDates(facts, now, TZ), others: [], cards: null, held: false, removal: true, nextSearchAt: now + 12 * DAY, before: true, ...over }
}
const factsArgs = (p: Person, now: number): Parameters<typeof factsOf> => {
  const { record, listings } = recordAt(p, now)
  return [record, listings, now]
}

export interface Told {
  /** Days since the first letters. */
  day: number
  at: number
  message: UpdateMessage
}

/** Every update that person gets at one pace, by the same decisions the job makes. */
export function story(p: Person, o: { pace?: UpdatePace; days?: number; renews?: boolean } = {}): Told[] {
  const { pace = 'right', days = 90 } = o
  const cards: { id: string; kind: Task['kind']; from: number; to: number }[] = [
    ...Array.from({ length: POSSIBLE }, (_, i) => ({ id: `listing-${i}`, kind: 'confirm_listing' as const, from: START - DAY, to: START - 4 * HOUR })),
    { id: 'q1', kind: 'question', from: START + 8 * DAY, to: START + 10 * DAY },
    { id: 'packet', kind: 'complaint', from: START + 72 * DAY, to: START + 74 * DAY },
  ]
  const out: Told[] = []
  const told: LedgerRow[] = []
  const keys = new Set<string>()
  const state: NoticeState = { pace }
  // Every ten minutes would find the same: something new is a letter, a reply, a form or a page, and the clock.
  const turns = new Set<number>()
  for (let d = -1; d <= days; d++) for (let h = 8; h < 21; h += d < 100 ? 1 : 4) turns.add(START + d * DAY + (h - 10) * HOUR + 10 * 60_000)
  for (const at of [...turns].sort((a, b) => a - b)) {
    const { record, listings } = recordAt(p, at)
    const facts = factsOf(record, listings, at)
    const mine = told.flatMap((r) => (r.told.profiles?.you ? [r.told.profiles.you] : []))
    const open = cards.filter((c) => c.from <= at && c.to > at)
    const s: Situation = {
      now: at, to: at - 60_000, local: localTime(at, TZ), tz: TZ, loginId: 'you', email: 'you@example.com', mailable: true, state,
      customer: { status: 'active', authorization: { signedAt: START - DAY }, firstLettersApprovedAt: START - HOUR, createdAt: START - 2 * DAY, legalName: 'x', jurisdiction: 'us-ca', mailbox: 'x' } as unknown as Customer,
      told: [...told].reverse(), keys,
      own: { profileId: 'you', facts, told: mine, news: newsOf(facts, mine, 0, at - 60_000), active: true, dates: answerDates(facts, at, TZ), removal: true, paused: false },
      others: [], cards: open.map((c) => ({ id: c.id, kind: c.kind, createdAt: c.from, own: true })),
      held: false, heldSince: null, plan: { endsAt: START + 365 * DAY, renews: o.renews ?? true }, perDay: PER_DAY, nextSearchAt: at + 12 * DAY, trouble: { limitDays: 0, outages: 0 }, seenAt: null,
    }
    const due = dueNow(s)
    if (!due || due.keys.some((k) => keys.has(k))) continue
    for (const k of due.keys) keys.add(k)
    const emailed = pace !== 'needs_me' || due.message.kind === 'needs_you'
    told.push({ id: `u${told.length}`, kind: due.message.kind, status: emailed ? 'sent' : 'kept', day: s.local.day, told: due.told, at, discreet: false })
    if (emailed) out.push({ day: Math.floor((at - START) / DAY + 0.1), at, message: due.message })
  }
  return out
}
