// Where a page of a people-search site stands and what is done about it now, worked out from the report apart from how it is drawn, so
// that every case can be tested. Nothing here says more than the report proves: "sent" is not "gone".

import type { CaseCard, CaseNow, CaseStep, PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow } from '@sepia/contracts'
import { auditConfirmedNote, type Standing } from './words'

type Site = PeopleSearchSiteRow
type Listing = PeopleSearchListing

/** What a sentence depends on besides the listing. */
export interface About {
  /** A dependent's first name; null: the reader. */
  name: string | null
  mode: PeopleSearchReport['mode']
  standing: Standing
  auditOnly: boolean
  c: CaseNow | null
  now: number
}

// ───────────── words ─────────────

const DAY = 86_400_000
const listed = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const full = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`)
const join = (...xs: (string | null | undefined | false)[]): string => xs.filter(Boolean).join(' ')

const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0)
/** Days between two moments on the reader's calendar. */
const apart = (from: number, to: number): number => Math.round((startOfDay(to) - startOfDay(from)) / DAY)
/** "today", "yesterday", "tomorrow", "Dec 21", with the year when it is far off. */
export function dayOf(at: number, now: number): string {
  const n = apart(now, at)
  if (n === 0) return 'today'
  if (n === 1) return 'tomorrow'
  if (n === -1) return 'yesterday'
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(Math.abs(n) > 300 ? { year: 'numeric' } : {}) })
}

/** The same inside a sentence: "yesterday", "on Dec 21". */
const onDay = (at: number, now: number): string => (Math.abs(apart(now, at)) < 2 ? dayOf(at, now) : `on ${dayOf(at, now)}`)
/** For something planned: a time that has passed is not a day any more. */
const due = (at: number, now: number): string => (at <= now ? 'next' : onDay(at, now))

/** Can a removal go out for this person at all, once they said yes? */
const mayRemove = (x: Pick<About, 'standing' | 'auditOnly' | 'mode'>): boolean => !x.auditOnly && x.mode !== 'dry_run' && !x.standing.noPlan && !(x.standing.held && !x.standing.lettersOnly)

// ───────────── where a listing stands ─────────────

/** `maybe`: nobody said yet that it is them. `you`: the next step is the person's. `wait`: nothing is asked of the site for now. `next`: it goes out by itself. `sent`: it was asked for. `stuck`: we got no further. */
export type Place = 'maybe' | 'you' | 'stuck' | 'wait' | 'next' | 'sent' | 'gone'

export interface Stand {
  place: Place
  text: string
  /** Something went wrong. */
  bad?: true
}

/** What "gone" rests on: the listing's own page, and a new search of the whole site after it. */
export const provenGone = (l: Pick<Listing, 'status' | 'gone' | 'removedAt'>): { page: boolean; site: boolean } => {
  const page = l.status === 'removed' && l.removedAt !== null
  return { page, site: page && l.gone === 'site' }
}

const BIRTH = { birthYear: 'birth year', birthDate: 'date of birth' } as const
export type BirthDetail = keyof typeof BIRTH
export const isBirthDetail = (v: unknown): v is BirthDetail => v === 'birthYear' || v === 'birthDate'

const stepOf = (steps: readonly CaseStep[] | undefined, l: Pick<Listing, 'id'>, ...kinds: CaseStep['kind'][]) => steps?.find((s) => s.listingId === l.id && kinds.includes(s.kind))
const cardOf = (c: CaseNow | null, l: Pick<Listing, 'id'>): CaseCard | undefined => c?.cards.find((k) => k.listingId === l.id)

/** The form was pressed, and the site's page did not say that it arrived. */
const unsureSent = (l: Pick<Listing, 'status' | 'optOut'>): boolean => !!l.optOut && !l.optOut.dryRun && l.optOut.outcome !== 'submitted' && l.status === 'awaiting_email'

/** Did the site turn its last search away, and was that after `since`? */
const refusedSince = (s: Pick<Site, 'outcome' | 'ours' | 'searchedAt' | 'latest'>, since: number): boolean => {
  const last = s.latest ?? { outcome: s.outcome, ours: s.ours, at: s.searchedAt ?? 0 }
  return !last.ours && last.at >= since && (last.outcome === 'captcha_failed' || last.outcome === 'blocked')
}

/** One listing in a line: where it stands and what comes next. */
export function stands(l: Listing, site: Pick<Site, 'name' | 'manualOptOut' | 'optOutUrl' | 'outcome' | 'ours' | 'searchedAt' | 'latest'>, x: About): Stand {
  const you = x.name ?? 'you'
  const day = (at: number) => dayOf(at, x.now)
  const look = stepOf(x.c?.now, l, 'recheck')
  const next = stepOf(x.c?.later, l, 'recheck')
  const letter = stepOf(x.c?.now, l, 'send_letter') ?? stepOf(x.c?.later, l, 'send_letter')
  // After the form went out: what is known of its page, and when it is opened next.
  const check = l.check && l.check.finishedAt > (l.askedAt ?? l.optOut?.at ?? 0) ? l.check : null
  const again = (first = 'We check') => (look ? 'We are checking now whether it is gone.' : next ? `${first} ${due(next.at, x.now)}.` : null)

  switch (l.status) {
    case 'found':
    case 'rejected':
      return { place: 'maybe', text: l.shownBy ? `${l.shownBy.engine} showed this page. It may be ${you}.` : l.givenByYou ? `You gave us this page. We could not read it.` : l.verdict === 'match' ? `It looks like ${you}. Only a yes is missing.` : `It may be ${you}, or somebody with the same name.` }
    case 'confirmed':
    case 'reappeared': {
      const back = l.status === 'reappeared'
      const start = back ? `It was gone and came back${l.returnedAt ? ` ${day(l.returnedAt)}` : ''}.` : ''
      if (x.auditOnly) return { place: 'wait', text: back ? `${start} Nothing is sent now.` : auditConfirmedNote(site) }
      if (x.mode === 'dry_run') return { place: 'wait', text: join(start, 'This is test mode, so nothing is sent.') }
      if (x.standing.noPlan) return { place: 'wait', text: join(start, 'The removal waits for a plan.') }
      if (!mayRemove(x)) return { place: 'wait', text: join(start, 'The removal waits until letters start.') }
      if (x.c?.state === 'paused') return { place: 'wait', text: join(start, 'The removal waits while everything is paused.') }
      if (stepOf(x.c?.now.filter((s) => s.state === 'now'), l, 'opt_out')) return { place: 'next', text: 'We are sending the removal now.' }
      const form = stepOf(x.c?.later, l, 'opt_out')
      if (letter) return { place: 'next', text: join(start, 'We are writing to the company behind the site.') }
      return { place: 'next', text: join(start, form ? `The removal goes out ${due(form.at, x.now)}.` : back ? 'We are asking for its removal again.' : 'The removal goes out next.') }
    }
    case 'submitted':
    case 'awaiting_email':
    case 'opted_out': {
      const card = cardOf(x.c, l)
      if (card?.kind === 'look') return { place: 'you', text: 'We asked for its removal and could not read its page since. Your own browser may show whether it is still there.' }
      if (card) return { place: 'you', text: 'The site mailed a link to confirm the removal, and it needs your own browser.' }
      const at = l.askedAt ?? l.optOut?.at ?? null
      const unsure = unsureSent(l)
      const confirmed = l.status === 'opted_out' && l.optOut?.outcome === 'submitted' ? ` ${day(l.optOut.at)}` : ''
      const sent = unsure ? `The removal went out${at ? ` ${day(at)}` : ''}, but the site did not say that it arrived.` : l.status === 'opted_out' ? `The site confirmed our request${confirmed}.` : at ? `Removal sent ${day(at)}.` : 'The removal was asked for.'
      if (stepOf(x.c?.now, l, 'confirm_link')) return { place: 'sent', text: `${sent} Its email came, and we are opening the link in it.` }
      if (l.gone === 'not_seen') return { place: 'sent', text: join(sent, 'We could not check yet.', again('We try again')) }
      if (check?.verdict === 'listed') return { place: 'sent', text: join(sent, `The page was still up ${day(check.finishedAt)}.`, again('We check again')) }
      return { place: 'sent', text: join(sent, again() ?? 'Not confirmed gone yet.') }
    }
    case 'removed': {
      const { page, site: everywhere } = provenGone(l)
      if (!page) return { place: 'stuck', text: 'The site no longer runs a people search, so there is nobody to ask and no page to check.' }
      const saw = `Its page no longer showed ${you} ${onDay(l.removedAt!, x.now)}`
      return { place: 'gone', text: everywhere ? `${saw}, and a new search of the site did not find ${you}.` : `${saw}. ${refusedSince(site, l.removedAt!) ? 'The site did not let us search it again.' : 'A new search of the site has not confirmed it yet.'}` }
    }
    case 'manual': {
      const place: Place = cardOf(x.c, l) || isBirthDetail(l.needs) ? 'you' : 'stuck'
      const why =
        l.needs === 'birthYear' || l.needs === 'birthDate' ? `The site will not remove it without ${x.name ? `${x.name}'s` : 'your'} ${BIRTH[l.needs]}.`
        : l.needs === 'site' ? 'The site wants a person to send its form. It is ready for you.'
        : l.needs === 'phone' ? 'The site wants a phone call, which we cannot make yet.'
        : l.needs === 'account' ? 'The site wants an account, which we cannot create yet.'
        : l.needs === 'pick' ? `Several records there could be ${you}, and we do not guess.`
        : 'This step needs a person.'
      return { place, text: why }
    }
    case 'failed':
      return letter ? { place: 'next', text: "The site's form did not work. We are writing to the company behind it." } : { place: 'stuck', text: 'The removal did not go through. It is on our list to fix.', bad: true }
    case 'id_refused':
      return { place: 'stuck', text: 'The site wanted an ID document. We refused, because we never send one.' }
  }
}

export interface Row {
  site: Site
  listing: Listing
  stand: Stand
}

/** What needs the person first, then what is stuck, under way and unclear. Gone comes last. The page groups them in this order. */
const ORDER: Place[] = ['you', 'stuck', 'next', 'sent', 'wait', 'maybe', 'gone']

/** The listings, each as a line. Within a kind they keep the order of the report: strongest first. */
export function rows(d: Pick<PeopleSearchReport, 'sites'>, x: About): Row[] {
  const all = d.sites.flatMap((site) => site.listings.filter((l) => l.status !== 'rejected').map((listing) => ({ site, listing, stand: stands(listing, site, x) })))
  return all.sort((a, b) => ORDER.indexOf(a.stand.place) - ORDER.indexOf(b.stand.place) || (a.stand.place === 'gone' ? (b.listing.removedAt ?? 0) - (a.listing.removedAt ?? 0) : 0))
}

const sites = (n: number): string => `${n} ${n === 1 ? 'site' : 'sites'}`
const running = (d: Pick<PeopleSearchReport, 'scan'>): boolean => d.scan?.status === 'running'

// ───────────── what the agent does now ─────────────

export interface Live {
  /** Changes when there is something new to say. */
  id: string
  what: string
  why: string | null
  busy: boolean
}

/** What is planned, as a sentence: "On Jan 1 we check whether the Spokeo listing is gone." */
const planned = (s: CaseStep, now: number): string => `${upper(due(s.at, now))} we ${lower(full(s.what))}`

/**
 * What the agent does at this moment and why; when it does nothing, what comes next. Null: nothing to say, or something waits
 * for the person, and a date far off beside it would read as if nothing happened until then.
 */
export function live(d: PeopleSearchReport, x: About): Live | null {
  const { c } = x
  const idle = (what: string, id = 'next'): Live => ({ id, what, why: null, busy: false })
  const quiet = (): Live | null => {
    if (asks(d, c).length) return null
    if (c?.later[0]) return idle(planned(c.later[0], x.now), c.later[0].id)
    const sent = rows(d, x).filter((r) => r.stand.place === 'sent').length
    if (sent) return idle(`We will check whether ${sent === 1 ? 'it is' : 'they are'} gone.`)
    return d.nextScanAt ? idle(searchAgain(d.nextScanAt, x.now)) : null
  }
  if (!c) return running(d) ? { id: 'searching', what: 'We are searching the sites now.', why: 'Results appear here as they come. You do not have to wait.', busy: true } : quiet()
  if (c.state === 'paused') return { id: 'paused', what: `Paused. Nothing is searched or sent for ${x.name ?? 'you'}.`, why: null, busy: false }
  const step = c.now.find((s) => s.state === 'now')
  if (step) return { id: step.id, what: full(step.what), why: step.why, busy: true }
  const soon = c.now[0]
  if (soon) return { id: soon.id, what: `Next: ${lower(full(soon.what))}`, why: soon.why, busy: true }
  if (c.state === 'deciding' || c.state === 'working') return { id: 'deciding', what: 'Reading what came back, to choose the next step.', why: null, busy: true }
  return running(d) ? { id: 'searching', what: 'We are searching the sites now.', why: null, busy: true } : quiet()
}

const searchAgain = (at: number, now: number): string => (at > now ? `We search again after ${dayOf(at, now)}.` : 'We search again soon.')

// ───────────── what needs the person ─────────────

export type Ask =
  | { id: string; kind: 'question'; site: Site; listing: Listing }
  | { id: string; kind: 'step' | 'search'; card: CaseCard; listing: Listing | null }
  | { id: string; kind: 'detail'; detail: BirthDetail; site: Site | null; /** Its card, which can also be closed with "I did it". */ taskId: string | null }

/** Everything that waits for the person, what matters most first. The page shows one at a time. */
export function asks(d: Pick<PeopleSearchReport, 'sites'>, c: CaseNow | null): Ask[] {
  const all = d.sites.flatMap((site) => site.listings.map((listing) => ({ site, listing })))
  const open = all.filter((r) => r.listing.status === 'found')
  const questions = [...open.filter((r) => r.listing.verdict === 'match'), ...open.filter((r) => r.listing.verdict !== 'match')]
  // One detail can free several listings: it is asked for once.
  const details = (['birthYear', 'birthDate'] as const).flatMap((detail): Ask[] => {
    const r = all.find((x) => x.listing.status === 'manual' && x.listing.needs === detail)
    return r ? [{ id: detail, kind: 'detail', detail, site: r.site, taskId: cardOf(c, r.listing)?.taskId ?? null }] : []
  })
  const card = (kind: CaseCard['kind']) => (c?.cards ?? []).filter((k) => k.kind === kind)
  const steps = [...card('removal'), ...card('look')].flatMap((k): Ask[] => {
    const listing = all.find((r) => r.listing.id === k.listingId)?.listing ?? null
    return listing && listing.status === 'manual' && isBirthDetail(listing.needs) ? [] : [{ id: k.taskId, kind: 'step', card: k, listing }]
  })
  return [
    ...questions.map((r): Ask => ({ id: r.listing.id, kind: 'question', ...r })),
    ...details,
    ...steps,
    ...card('search').map((k): Ask => ({ id: k.taskId, kind: 'search', card: k, listing: null })),
  ]
}

/** What to do for a step only their own browser can take, in one line. The card's own text says why. */
export function handOver(a: { kind: 'search' | 'form' | 'other' }, site: string): string | null {
  if (a.kind === 'search') return `${site} does not let our browser in, but usually lets yours. Search there, and tell us what you see.`
  return a.kind === 'form' ? 'Open the form, copy in what is below and send it. Then come back here. Use the email address below, not your own: the reply then comes to us, and we finish it.' : null
}

/** What the sites without an answer did, each group with its number. A check, a condition and a refusal are three things. */
export function didInstead(n: { humanCheck: number; wantsFirst: number; refused: number; unread: number }): string[] {
  const parts = [[n.humanCheck, 'asked for a human check'], [n.wantsFirst, `${n.wantsFirst === 1 ? 'wants' : 'want'} something first`], [n.refused, 'refused to let us look'], [n.unread, 'could not be read']] as const
  return parts.flatMap(([k, did]) => (k ? [`${k} ${did}`] : []))
}

/** How the sites answered, for the end of the free audit. Empty: an older API, which does not say. */
export function answersSaid(t: PeopleSearchReport['totals']): string {
  if (t.answered === undefined) return ''
  const others = didInstead({ humanCheck: t.humanCheck ?? 0, wantsFirst: t.wantsFirst ?? 0, refused: t.turnedAway ?? 0, unread: t.couldNotRead ?? 0 })
  const ours = t.notSearched ? `${sites(t.notSearched)} could not be searched, because our own browser was down.` : null
  const all = t.answered + (t.humanCheck ?? 0) + (t.wantsFirst ?? 0) + (t.turnedAway ?? 0) + (t.couldNotRead ?? 0)
  return join(all > 0 && `${t.answered === all ? (all === 1 ? 'The site' : `All ${all} sites`) : `${t.answered || 'None'} of ${sites(all)}`} answered.`, others.length > 0 && `${listed(others)}.`, ours)
}

// ───────────── search engines ─────────────

/** They are asked too, until the person turns it off: what they are told and what they are not. `short` is the one sentence of setup. */
export function webWords(web: Pick<NonNullable<CaseNow['web']>, 'engines'>, name: string | null): { short: string; text: string } {
  const [your, their] = name ? [`${name}'s`, 'their'] : ['your', 'your']
  const it = web.engines.length > 1 ? 'they see' : 'it sees'
  return {
    short: `We also search ${listed(web.engines)} for ${name ?? 'you'}: ${it} ${your} name and, where it helps, ${their} cities, ${their} age and the relatives you name, and you can turn that off under Information.`,
    text: `${web.engines.length > 1 ? 'They' : 'It'} can show ${your} listings on sites that do not let us look. ${web.engines.length > 1 ? 'They' : 'It'} ${web.engines.length > 1 ? 'see' : 'sees'} ${your} name and, where it helps, ${their} cities, ${their} age and the relatives you named. We never give ${web.engines.length > 1 ? 'them' : 'it'} a phone number or an email address.`,
  }
}
