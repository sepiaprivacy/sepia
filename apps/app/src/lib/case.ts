// What the people-search page says, worked out from the report apart from how it is drawn, so that every case can be tested:
// the answer at its top, what the agent does now, what needs the person, where each listing stands and its story, the other
// sites, and what was done. Nothing here says more than the report proves: "sent" is not "gone", and "no match" is not "not listed".

import type { CaseCard, CaseNow, CaseStep, ListingFact, PeopleSearchAttempt, PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow } from '@sepia/contracts'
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
/** At the start of a sentence, or as the head of a day. */
export const dayHead = (at: number, now: number): string => (apart(at, now) > 1 && apart(at, now) < 7 ? `${new Date(at).toLocaleDateString('en-US', { weekday: 'long' })}, ${dayOf(at, now)}` : upper(dayOf(at, now)))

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

/** The headings the lines stand under, in this order. Those with no line are left out. */
export const GROUPS: readonly Place[] = ORDER
export const groupTitle = (p: Place, name: string | null): string =>
  ({ you: 'Waiting for you', stuck: 'Not removed yet', next: 'Goes out next', sent: `Asked to remove ${name ?? 'you'}`, wait: 'Not asked to remove it yet', maybe: `May be ${name ?? 'you'}`, gone: 'Gone' })[p]

/** The listings, each as a line. Within a kind they keep the order of the report: strongest first. */
export function rows(d: Pick<PeopleSearchReport, 'sites'>, x: About): Row[] {
  const all = d.sites.flatMap((site) => site.listings.filter((l) => l.status !== 'rejected').map((listing) => ({ site, listing, stand: stands(listing, site, x) })))
  return all.sort((a, b) => ORDER.indexOf(a.stand.place) - ORDER.indexOf(b.stand.place) || (a.stand.place === 'gone' ? (b.listing.removedAt ?? 0) - (a.listing.removedAt ?? 0) : 0))
}

/** "Jordan Rivera, 38, Oakland, CA": which one it is, where the site's name does not say it. */
export const whoIsIt = (l: Pick<Listing, 'name' | 'age' | 'locations'>): string => [l.name, l.age, l.locations[0]].filter(Boolean).join(', ')

// ───────────── the answer ─────────────

export interface Said {
  lead: string
  /** What belongs right beside it, quieter. Empty: nothing does. */
  more: string
  /** The part of `more` that says what the answer does not cover. The dashboard says it too. */
  limit: string
}

const running = (d: Pick<PeopleSearchReport, 'scan'>): boolean => d.scan?.status === 'running'
const sites = (n: number): string => `${n} ${n === 1 ? 'site' : 'sites'}`

/** Each site counts once, by its listing that is furthest from gone. */
function byPlace(all: readonly Row[]): Map<Place, Site[]> {
  const worst = new Map<string, Row>()
  for (const r of all) if (r.stand.place !== 'maybe' && !worst.has(r.site.siteId)) worst.set(r.site.siteId, r)
  const out = new Map<Place, Site[]>()
  for (const r of worst.values()) out.set(r.stand.place, [...(out.get(r.stand.place) ?? []), r.site])
  return out
}

const PART: Record<Exclude<Place, 'maybe'>, [one: string, many: string]> = {
  gone: ['is gone', 'are gone'],
  sent: ['was asked to remove', 'were asked to remove'],
  next: ['will be asked next', 'will be asked next'],
  you: ['needs you', 'need you'],
  wait: ['has not been asked', 'have not been asked'],
  stuck: ['is stuck', 'are stuck'],
}

/** What a site did in place of answering its last search. Null: it answered, or waits. A listing it has can be from before. */
function closedHow(s: Site): 'refused' | 'unread' | 'ours' | null {
  const has = s.listings.some((l) => l.status !== 'rejected')
  if (s.status === 'pending' || s.status === 'skipped' || (s.status !== 'error' && !has)) return null
  const last = s.latest ?? s
  if (last.ours) return 'ours'
  return last.outcome === 'captcha_failed' || last.outcome === 'blocked' ? 'refused' : last.outcome === 'failed' || s.status === 'error' ? 'unread' : null
}

/** What those sites did, without a full stop: "would not let us look". */
function howClosed(list: readonly Site[]): string {
  const did = new Set(list.map(closedHow))
  return did.size > 1 ? (did.has('ours') ? 'gave us no answer' : 'did not let us look or could not be read') : did.has('ours') ? 'could not be searched' : did.has('unread') ? 'could not be read' : 'would not let us look'
}

/** Where am I exposed, and what is being done about it? */
export function answer(d: PeopleSearchReport, x: About): Said {
  const you = x.name ?? 'you'
  const all = rows(d, x)
  const places = byPlace(all)
  const mine = [...places.values()].flat().length
  const n = (p: Place) => places.get(p)?.length ?? 0
  const maybe = [...new Set(all.filter((r) => r.stand.place === 'maybe').map((r) => r.site.siteId))]
  const busy = running(d)
  const done = busy && d.scan!.sitesTotal ? `${d.scan!.sitesSearched} of ${sites(d.scan!.sitesTotal)} searched.` : null
  const say = (lead: string, more: string, limit = ''): Said => ({ lead, more: join(more, limit), limit })
  const shut = busy ? [] : d.sites.filter(closedHow)

  if (!mine && !maybe.length) {
    if (!d.scan) return say(`We have not searched for ${you} yet.`, 'A search looks at sites that publish people’s names, addresses and relatives.')
    if (busy) return say(`We are looking for ${you} on ${sites(d.scan.sitesTotal)}.`, d.scan.sitesSearched ? `${d.scan.sitesSearched} searched, and nothing found.` : 'They publish people’s names, addresses and relatives.')
    const answered = d.sites.filter((s) => s.status === 'not_found')
    if (!answered.length) return say('No site gave an answer this time.', '', `That says nothing about whether ${x.name ? `${x.name} is` : 'you are'} listed.`)
    const clean = answered.every((s) => s.outcome === 'none' && !s.unanswered?.length)
    const where = answered.length === 1 ? 'the one site that answered' : `the ${answered.length} sites that answered`
    return say(
      clean ? `We did not find ${you} on ${where}.` : `We found nobody who is clearly ${you} on ${where}.`,
      '',
      shut.length ? `${sites(shut.length)} ${howClosed(shut)}. ${upper(you)} could still be listed there, or under another name or city.` : `There are other sites, and a site can list ${you} without showing it to us.`,
    )
  }

  // Most sites gave no answer: then what was found is the smaller part of it.
  const asked = d.sites.filter((s) => s.status !== 'pending' && s.status !== 'skipped').length
  const mostShut = shut.length * 2 > asked ? `${shut.length} of ${sites(asked)} ${howClosed(shut)}.` : ''

  if (!mine) {
    const one = maybe.length === 1 ? d.sites.find((s) => s.siteId === maybe[0])!.name : null
    return say(`${upper(you)} may be listed on ${one ?? sites(maybe.length)}.`, done ?? '', mostShut)
  }

  if (n('gone') === mine) {
    const gone = all.filter((r) => r.stand.place === 'gone')
    const everywhere = gone.every((r) => provenGone(r.listing).site)
    const unclear = all.filter((r) => r.stand.place === 'maybe').length
    const others = shut.filter((s) => !s.listings.some((l) => l.status !== 'rejected'))
    const [only] = gone
    const proof = gone.length === 1 ? `We opened its page again, and it does not show ${you} any more.` : `We opened each page again, and none shows ${you} any more.`
    return say(
      gone.length === 1 ? `The listing we found on ${only!.site.name} is gone.` : `${gone.length === 2 ? 'Both' : `All ${gone.length}`} listings we found are gone.`,
      join(proof, everywhere && `A new search did not find ${you} there either.`, unclear > 0 && `${unclear} more ${unclear === 1 ? 'listing' : 'listings'} may be ${you}.`, done),
      others.length ? `${others.length} other ${others.length === 1 ? 'site' : 'sites'} ${howClosed(others)}, so ${you} may still be listed there.` : '',
    )
  }

  // Nothing is asked of any site: that comes before the numbers.
  const idle = n('wait') && !n('sent') && !n('next') ? (x.auditOnly ? 'We only search here.' : x.mode === 'dry_run' ? 'This is test mode, so nothing is sent.' : x.standing.noPlan ? `Removing ${mine === 1 ? 'it' : 'them'} needs a plan.` : x.c?.state === 'paused' ? '' : 'Removals start when letters start.') : ''
  const more = join(idle, done)
  if (mine === 1) {
    const [place, [site]] = [...places][0]! as [Exclude<Place, 'maybe'>, [Site]]
    const how = { gone: '', sent: `It was asked to remove ${you}.`, next: 'The removal goes out next.', you: 'The removal needs you.', wait: 'The removal has not started.', stuck: 'We could not get it removed yet.' }[place]
    return say(`We found ${you} on ${site.name}. ${how}`, more, mostShut)
  }
  const part = (p: Exclude<Place, 'maybe'>, many: boolean) => `${PART[p][many ? 1 : 0]}${p === 'sent' ? ` ${you}` : ''}`
  const parts = (['gone', 'sent', 'next', 'you', 'stuck', 'wait'] as const).filter(n)
  const how =
    parts.length > 1 ? parts.map((p) => `${n(p)} ${part(p, n(p) > 1)}`).join(', ')
    : parts[0] === 'wait' ? 'No removal has started'
    : `${mine === 2 ? 'Both' : `All ${mine}`} ${part(parts[0]!, true)}`
  return say(`We found ${you} on ${sites(mine)}. ${how}.`, more, mostShut)
}

/** The same in one line, for the dashboard. */
export function inShort(d: PeopleSearchReport, x: About): string {
  const { lead, limit } = answer(d, x)
  return join(lead, limit, running(d) && d.scan!.sitesSearched > 0 && 'We are still searching.')
}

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
  | { id: string; kind: 'web'; web: NonNullable<CaseNow['web']> }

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
    ...(c?.web && c.web.answer === null ? card('web').slice(0, 1).map((k): Ask => ({ id: k.taskId, kind: 'web', web: c.web! })) : []),
    ...card('search').map((k): Ask => ({ id: k.taskId, kind: 'search', card: k, listing: null })),
  ]
}

/** `put off`: asked again after the others. */
export function inTurn(all: readonly Ask[], putOff: readonly string[]): Ask[] {
  const late = (a: Ask) => putOff.lastIndexOf(a.id)
  return [...all].sort((a, b) => late(a) - late(b))
}

/**
 * The one that is shown stays until the person answers it or puts it off, or the report drops it. The report is fetched again every few seconds
 * while a search runs, and a stronger match that comes in must not slip under a finger that is about to press "Yes, that's me".
 */
export const keepShown = (queue: readonly Ask[], shown: string | null): Ask | undefined => queue.find((a) => a.id === shown) ?? queue[0]

/** Is this listing what the person is being asked about? Then its line is not shown a second time. */
export const isAskedAbout = (a: Ask | undefined, r: Pick<Row, 'site' | 'listing'>): boolean =>
  !!a && (a.kind === 'question' ? a.listing.id === r.listing.id : a.kind === 'detail' ? r.listing.status === 'manual' && r.listing.needs === a.detail && a.site?.siteId === r.site.siteId : a.kind === 'step' && a.card.listingId === r.listing.id)

/** "2 more questions after this." */
export function moreAfter(rest: readonly Ask[]): string {
  const n = rest.length
  const what = rest.every((a) => a.kind === 'question' || a.kind === 'web') ? 'question' : 'thing'
  return n ? `${n} more ${what}${n === 1 ? '' : 's'} after this.` : ''
}

/** What to do for a step only their own browser can take, in one line. The card's own text says why. */
export function handOver(a: { kind: 'search' | 'form' | 'other' }, site: string): string | null {
  if (a.kind === 'search') return `${site} does not let our browser in, but usually lets yours. Search there, and tell us what you see.`
  return a.kind === 'form' ? 'Open the form, copy in what is below and send it. Then come back here. Use the email address below, not your own: the reply then comes to us, and we finish it.' : null
}

const FACT_LABEL: Record<ListingFact['kind'], string> = {
  name: 'Name', middle_name: 'Middle name', surname_spelling: 'Surname', suffix: 'Jr. or Sr.', age: 'Age', current_city: 'City', past_city: 'Past city', region: 'City', other_place: 'Other places', relative: 'Relative', phone: 'Phone', email: 'Email',
}
/** What decides comes first: what does not fit, then age and suffix, which tell a relative apart. */
const FACT_ORDER: ListingFact['kind'][] = ['age', 'suffix', 'middle_name', 'surname_spelling', 'name', 'current_city', 'past_city', 'relative', 'phone', 'email', 'region', 'other_place']

export interface FactRow {
  label: string
  shown: string
  /** What is off about it. Null: it fits, or it was not compared. */
  says: string | null
  fits: boolean | null
}

/** What the listing shows, each beside what the person told us. A name that is simply theirs is the heading already and is left out. */
export function factRows(l: Pick<Listing, 'facts' | 'locations' | 'relatives'>, name: string | null = null, now = Date.now()): FactRow[] {
  // Only the year is compared, so the birthday may still be to come.
  const born = (year: string) => {
    const age = new Date(now).getFullYear() - Number(year)
    return Number.isFinite(age) ? `but ${name ?? 'you'} would be ${age - 1} or ${age}` : 'which does not fit'
  }
  const facts = (l.facts ?? []).filter((f) => f.shown && !(f.kind === 'name' && f.effect === 'agrees'))
  const says = (f: ListingFact): string | null => {
    if (f.effect === 'agrees') return null
    if (f.effect === 'conflicts') return !f.ours ? 'which does not fit' : f.kind === 'age' ? born(f.ours) : `but you told us ${f.ours}`
    if (f.kind === 'region' || f.kind === 'other_place') return `not ${f.kind === 'region' ? 'a city' : 'places'} you told us`
    return !f.ours ? null : f.kind === 'age' ? 'close to the age that fits' : `close to ${f.ours}`
  }
  if (facts.length)
    return facts
      .sort((a, b) => Number(b.effect === 'conflicts') - Number(a.effect === 'conflicts') || FACT_ORDER.indexOf(a.kind) - FACT_ORDER.indexOf(b.kind))
      .map((f) => ({ label: FACT_LABEL[f.kind], shown: f.shown!, says: says(f), fits: f.effect === 'agrees' ? true : f.effect === 'conflicts' ? false : null }))
  // Not compared one by one: as the site prints it.
  const plain = (one: string, many: string, xs: readonly string[]): FactRow[] => (xs.length ? [{ label: xs.length === 1 ? one : many, shown: xs.slice(0, 4).join('; '), says: null, fits: null }] : [])
  return [...plain('City', 'Cities', l.locations), ...plain('Relative', 'Relatives', l.relatives)]
}

/** Which of it fits, said once for all of it. Empty: none does, or nothing was compared. */
export function fitSaid(rows: readonly FactRow[]): string {
  const fit = [...new Set(rows.filter((r) => r.fits).map((r) => r.label))]
  if (!fit.length) return ''
  return fit.length === rows.length && rows.length > 1 ? 'This matches what you told us.' : `${listed(fit.map((x, i) => (i ? lower(x) : x)))} ${fit.length === 1 ? 'matches' : 'match'} what you told us.`
}

const MATCHED: [RegExp, string][] = [[/^Name matches\.$/, 'name'], [/^Lists .+ city \(.+\)\.$/, 'city'], [/^Age \d+ fits .+ birth year\.$/, 'age'], [/^Lists a relative .+ named\.$/, 'relative']]
/** The matcher's reasons as one sentence where every one of them is a plain match. Any other is shown as it was written. */
export function reasonsSaid(reasons: readonly string[]): string {
  const what = reasons.map((r) => MATCHED.find(([is]) => is.test(r))?.[1])
  return what.length > 1 && what.every((w) => w) ? `The ${listed(what as string[])} match what you told us.` : reasons.join(' ')
}

/** Said beside a question about a page we did not read ourselves. Null: we did. */
export function notRead(l: Pick<Listing, 'shownBy' | 'givenByYou'>, site: Pick<Site, 'name' | 'outcome' | 'ours' | 'searchedAt' | 'latest'>): string | null {
  if (l.givenByYou) return 'You gave us this page. We could not read it.'
  if (!l.shownBy) return null
  return refusedSince(site, 0) ? `We saw this in ${l.shownBy.engine}. ${site.name} did not let us in, so we have not read the page itself.` : `We saw this in ${l.shownBy.engine}. We have not read the page itself.`
}

// ───────────── the story of a listing ─────────────

/** Pictures kept per site for one search. */
export const SHOTS_NOTE = 'We keep a picture of up to 3 listings per site for each search, and this is not one of them.'

export interface Event {
  /** Null: we do not know the day. */
  at: number | null
  say: string
  /** Still to come. */
  ahead?: true
  /** The first sight of it. */
  first?: true
}

/** From the first sight of it to the proof that it is gone, in the order it happened. */
export function story(l: Listing, site: Pick<Site, 'name' | 'searchedAt'>, x: About): Event[] {
  const you = x.name ?? 'you'
  const out: Event[] = [{ at: l.firstSeenAt, say: l.shownBy ? `${l.shownBy.engine} showed this page on ${site.name}. We have not read the page itself.` : l.givenByYou ? `You gave us the address of this page. We could not read it.` : `We found it on ${site.name}.`, first: true }]
  if (l.status === 'found' || l.status === 'rejected') return out
  // Who approved it is not in the report, and today's setting may not be that day's: a yes nobody gave is never claimed.
  out.push({ at: l.approvedAt ?? null, say: 'It was approved for removal.' })

  const o = l.optOut
  const asked = l.askedAt ?? null
  const isSent = !['confirmed', 'reappeared', 'manual', 'failed', 'id_refused'].includes(l.status)
  if (o?.dryRun) out.push({ at: o.at, say: 'We wrote down what we would send. Test mode sends nothing.' })
  else if (o && o.outcome === 'submitted') {
    // The site's own link was opened on a later day: two things that happened.
    const later = asked !== null && o.at - asked > 3_600_000 && (l.status === 'opted_out' || l.status === 'removed')
    out.push({ at: later ? asked : o.at, say: 'We asked the site to remove it.' })
    if (later) out.push({ at: o.at, say: 'The site mailed a link. We opened it, and the site confirmed our request.' })
  } else if (o && isSent && asked !== null && Math.abs(asked - o.at) < 3_600_000) out.push({ at: asked, say: 'We sent the removal, but the site did not say that it arrived.' })
  else {
    if (o) out.push({ at: o.at, say: { captcha_failed: 'We opened the site’s form. It asked for a human check, and we stop there.', blocked: 'We opened the site’s form. It did not let us finish.', needs_id: 'We opened the site’s form. It wanted an ID document, and we refused.' }[o.outcome as string] ?? 'We tried the site’s form. It did not go through.' })
    if (isSent && (asked !== null || l.status !== 'removed')) out.push({ at: asked, say: 'The removal was asked for.' })
  }

  const k = l.check
  if (k) out.push({ at: k.finishedAt, say: k.verdict === 'gone' ? `We opened the page again. It no longer shows ${you}.` : k.verdict === 'listed' ? `We opened the page again. It still showed ${you}.` : 'We opened the page again. The site did not let us read it.' })
  else if (provenGone(l).page) out.push({ at: l.removedAt ?? null, say: `We opened the page again. It no longer shows ${you}.` })
  if (provenGone(l).site) out.push({ at: Math.max(site.searchedAt ?? 0, l.removedAt ?? 0) || null, say: `We searched ${site.name} again. It showed nobody who may be ${you}.` })
  if (l.returnedAt) out.push({ at: l.returnedAt, say: 'It was gone and came back.' })

  // What has no day stays where it stands in the story.
  let last = 0
  const dated = out.map((e) => ({ e, at: (last = e.at ?? last) })).sort((a, b) => a.at - b.at).map(({ e }) => e)
  const steps = (x.c?.later ?? []).filter((s) => s.listingId === l.id).map((s): Event => ({ at: s.at > x.now ? s.at : null, say: s.kind === 'recheck' ? `We check${k ? ' again' : ''} whether it is gone.` : `We ${lower(full(s.what))}`, ahead: true }))
  const mail: Event[] = l.status === 'awaiting_email' && !unsureSent(l) && !cardOf(x.c, l) ? [{ at: null, say: 'The site may still mail us a link to confirm it.', ahead: true }] : []
  const ahead = [...mail, ...steps]
  return [...dated, ...ahead]
}

/** The picture that says most about where a listing stands. The others are with the proof. */
export function picture(l: Listing, site: Pick<Site, 'name'>, now: number): { path: string; of: 'check' | 'sent' | 'listing' | 'engine'; caption: string } | null {
  const day = (at: number) => dayOf(at, now)
  const check = l.check?.screenshotUrl && (l.status === 'removed' || l.check.finishedAt > (l.askedAt ?? l.optOut?.at ?? 0)) ? l.check : null
  if (check) return { path: check.screenshotUrl!, of: 'check', caption: `The page as we saw it ${day(check.finishedAt)}.` }
  if (l.screenshotUrl && !l.shownBy) return { path: l.screenshotUrl, of: 'listing', caption: `The listing as we found it on ${site.name}.` }
  if (l.shownBy?.screenshotUrl) return { path: l.shownBy.screenshotUrl, of: 'engine', caption: `What ${l.shownBy.engine} showed ${day(l.shownBy.at)}.` }
  return l.optOut?.screenshotUrl ? { path: l.optOut.screenshotUrl, of: 'sent', caption: `What the site showed after we ${l.optOut.outcome === 'submitted' ? 'asked' : 'tried'}.` } : null
}

// ───────────── the other sites ─────────────

export type RestKind = 'none' | 'partly' | 'refused' | 'unread' | 'ours' | 'pending' | 'skipped'
export interface RestGroup {
  kind: RestKind
  title: string
  sites: Site[]
}

const restKind = (s: Site): RestKind =>
  s.status === 'skipped' ? 'skipped' : s.status === 'pending' ? 'pending' : s.status !== 'error' ? (s.unanswered?.length ? 'partly' : 'none') : s.ours ? 'ours' : s.outcome === 'captcha_failed' || s.outcome === 'blocked' ? 'refused' : 'unread'

/** Sites without a listing, by what they did when they were asked. */
export function rest(d: Pick<PeopleSearchReport, 'sites' | 'scan'>): RestGroup[] {
  const without = d.sites.filter((s) => !s.listings.some((l) => l.status !== 'rejected'))
  const busy = running(d)
  const TITLE: Record<RestKind, string> = { none: 'Showed no match', partly: 'Answered only part of the search', refused: 'Would not let us look, so you may be listed there', unread: 'Could not be read, so you may be listed there', ours: 'Our own browser was down', pending: busy ? 'Still to come' : 'Not searched yet', skipped: 'Not searched' }
  return (Object.keys(TITLE) as RestKind[]).flatMap((kind) => {
    const list = without.filter((s) => restKind(s) === kind)
    return list.length ? [{ kind, title: kind === 'none' && list.some((s) => s.outcome !== 'none') ? 'Showed no clear match' : TITLE[kind], sites: list }] : []
  })
}

/**
 * Those in a sentence for each: "7 other sites showed no match. 2 would not let us look." It is what opens the list. Where the top of the
 * page has said it, as while a search runs, it is only "See the 9 other sites". `closed`: the top says which gave no answer.
 */
export function restSaid(d: Pick<PeopleSearchReport, 'sites' | 'scan'>, closed = false): string {
  const every = rest(d)
  const some = d.sites.some((s) => s.listings.some((l) => l.status !== 'rejected'))
  const busy = running(d)
  const count = every.reduce((n, g) => n + g.sites.length, 0)
  const see = !count ? '' : `See ${count === 1 ? `the ${some ? 'other ' : ''}site` : some ? `the ${count} other sites` : `all ${count} sites`}`
  const groups = every.filter((g) => !(closed && (g.kind === 'refused' || g.kind === 'unread' || g.kind === 'ours')))
  if (busy || !groups.length || (!some && closed)) return see
  return groups
    .map((g, i) => {
      const n = g.sites.length
      const who = i ? `${n}` : `${n} ${some ? 'other ' : ''}${n === 1 ? 'site' : 'sites'}`
      const was = n === 1 ? 'was' : 'were'
      switch (g.kind) {
        case 'none':
          return `${who} showed ${g.title === 'Showed no match' ? 'no match' : 'no clear match'}.`
        case 'partly':
          return `${who} answered only part of our search.`
        case 'refused':
          return `${who} would not let us look.`
        case 'unread':
          return `${who} could not be read.`
        case 'ours':
          return `${who} ${was} not searched, because our own browser was down.`
        case 'pending':
          return `${who} ${n === 1 ? 'waits' : 'wait'} for a search.`
        case 'skipped':
          return `${who} ${was} not searched.`
      }
    })
    .join(' ')
}

/** When it was searched, how far that reaches, and when it is searched again. `known`: the top of the page says the last already. */
export function searchedSaid(d: Pick<PeopleSearchReport, 'scan' | 'nextScanAt'>, now: number, known = false): string {
  const { scan } = d
  if (!scan || scan.status === 'running') return ''
  const day = dayOf(scan.finishedAt ?? scan.startedAt, now)
  const start = scan.status === 'failed' ? `The last search, ${day}, broke off before it was finished.` : `Last searched ${day}. That search covered ${scan.sitesTotal} people-search ${scan.sitesTotal === 1 ? 'site' : 'sites'}. There are others.`
  return join(start, d.nextScanAt && !known ? searchAgain(d.nextScanAt, now) : null)
}

/** How the sites answered, for the end of the free audit. Empty: an older API, which does not say. */
export function answersSaid(t: PeopleSearchReport['totals']): string {
  if (t.answered === undefined) return ''
  const parts = [[t.humanCheck, 'asked for a human check'], [t.turnedAway, 'turned us away'], [t.couldNotRead, 'could not be read']] as const
  const others = parts.flatMap(([n, did]) => (n ? [`${n} ${did}`] : []))
  const ours = t.notSearched ? `${sites(t.notSearched)} could not be searched, because our own browser was down.` : null
  const all = t.answered + (t.humanCheck ?? 0) + (t.turnedAway ?? 0) + (t.couldNotRead ?? 0)
  return join(all > 0 && `${t.answered === all ? (all === 1 ? 'The site' : `All ${all} sites`) : `${t.answered || 'None'} of ${sites(all)}`} answered.`, others.length > 0 && `${listed(others)}.`, ours)
}

// ───────────── what we did, and why ─────────────

export interface Line {
  id: string
  at: number
  what: string
  result: string | null
  why: string | null
}

const ENDED: Record<PeopleSearchAttempt['outcome'], string> = { found: 'It showed people.', none: 'It showed no match.', captcha_failed: 'It asked for a human check, and we stop there.', blocked: 'The site did not let us in.', failed: 'The page could not be read.' }

/** Everything that was done, the newest first. Without the investigator it is put together from the searches and the listings. */
export function timeline(d: Pick<PeopleSearchReport, 'sites'>, x: About): Line[] {
  if (x.c) return x.c.done.map((s) => ({ id: s.id, at: s.at, what: full(s.what), result: s.result, why: s.why }))
  const out = d.sites.flatMap((s): Line[] => [
    ...(s.attempts ?? []).map((a) => ({ id: a.id, at: a.finishedAt, what: `Searched ${s.name} for ${a.label}.`, result: a.ours ? 'Our own browser was down.' : ENDED[a.outcome], why: null })),
    ...s.listings.flatMap((l): Line[] => story(l, s, x).flatMap((e, i) => (e.at && !e.ahead && !e.first ? [{ id: `${l.id}-${i}`, at: e.at, what: `${s.name}: ${lower(e.say)}`, result: null, why: null }] : []))),
  ])
  return out.sort((a, b) => b.at - a.at)
}

/** What is planned for a later day, soonest first. */
export const plans = (x: About): Line[] => (x.c?.later ?? []).map((s) => ({ id: s.id, at: s.at, what: planned(s, x.now), result: null, why: s.why }))

/** The same lines under their days. */
export function byDay(lines: readonly Line[]): { day: number; lines: Line[] }[] {
  const out: { day: number; lines: Line[] }[] = []
  for (const l of lines) {
    const day = startOfDay(l.at)
    if (out.at(-1)?.day === day) out.at(-1)!.lines.push(l)
    else out.push({ day, lines: [l] })
  }
  return out
}

// ───────────── consent ─────────────

/** May search engines be asked? What they are told and what they are not. */
export function webWords(web: Pick<NonNullable<CaseNow['web']>, 'engines'>, name: string | null): { question: string; text: string } {
  const [your, their] = name ? [`${name}'s`, 'their'] : ['your', 'your']
  return {
    question: `May we search ${listed(web.engines)} for ${name ?? 'you'}?`,
    text: `${web.engines.length > 1 ? 'They' : 'It'} can show ${your} listings on sites that do not let us in. ${web.engines.length > 1 ? 'They' : 'It'} would see ${your} name and, where it helps, ${their} cities, ${their} age and the relatives you named. We never give ${web.engines.length > 1 ? 'them' : 'it'} a phone number or an email address.`,
  }
}
