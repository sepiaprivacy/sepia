// What Home says, worked out apart from how it is drawn, so that every state can be tested. The sentence is always the standing
// answer (where am I listed, how much is gone), never the news. First match wins, in the order of `homeSaid`.
//
// Pages are counted as the emails count them (ProgressStanding.pages and pagesGone). The names are sites.

import { stillInTime, type Dashboard, type PeopleSearchListing, type PeopleSearchReport, type ProgressView } from '@sepia/contracts'
import { didInstead, live, stands, type About } from './case'
import { nf } from './format'
import { around, day, listed, many, Num, num, onDay, upper, whose } from './say'
import { lettersHeld, type Standing } from './words'

export interface HomeFacts {
  /** A dependent's first name. Null: the reader. */
  name: string | null
  setUp: boolean
  paused: boolean
  revokedAt: number | null
  stoppedAt: number | null
  auditOnly: boolean
  standing: Standing
  trouble: NonNullable<Dashboard['agent']['trouble']> | null
  search: PeopleSearchReport | undefined
  progress: Pick<ProgressView, 'standing' | 'next'> | undefined
  /** This login gets our email about the search. */
  emails: boolean
  /** Something waits for an answer. */
  asked: boolean
  now: number
}

export type HomeState = 'stopped' | 'withdrawn' | 'paused' | 'not_searched' | 'searching' | 'trouble' | 'back' | 'unsigned' | 'free' | 'audit_only' | 'waiting_yes' | 'under_way' | 'all_gone' | 'nothing'

export interface HomeSaid {
  state: HomeState
  said: string
  /** One more sentence right under it. */
  more: string | null
}

type GroupId = 'back' | 'yes' | 'you' | 'next' | 'up' | 'asked' | 'unseen' | 'stuck' | 'gone' | 'plain'
export interface SiteName {
  siteId: string
  name: string
  listingId: string
  pages: number
}
export interface NameGroup {
  id: GroupId
  /** In front of the names. Null: the sentence above says what they are. */
  word: string | null
  names: SiteName[]
}

const WORD: Record<GroupId, string | null> = {
  back: 'Back again:',
  yes: 'Waiting for your yes:',
  you: 'Waiting for you:',
  next: 'We ask next:',
  // Only where a look after we asked still showed them.
  up: 'Still up when we looked:',
  asked: 'Asked, not checked yet:',
  unseen: 'Asked, and we could not look since:',
  stuck: 'We are stuck at:',
  gone: 'Gone, we checked:',
  plain: null,
}
/** Furthest from gone first: a site with two pages stands where its worse one does. */
const ORDER: GroupId[] = ['back', 'yes', 'you', 'next', 'up', 'asked', 'unseen', 'stuck', 'gone', 'plain']

export const aboutOf = (f: HomeFacts): About => ({ name: f.name, mode: f.search?.mode ?? 'approve', standing: f.standing, auditOnly: f.auditOnly, c: f.search?.case ?? null, now: f.now })

const SENT: ReadonlySet<PeopleSearchListing['status']> = new Set(['submitted', 'awaiting_email', 'opted_out'])

/** Is it certain enough to say that this page shows them? */
const sure = (l: PeopleSearchListing): boolean => l.status !== 'rejected' && !(l.status === 'found' && l.verdict !== 'match')

/** Nothing can be asked of any site yet. */
const idle = (f: HomeFacts): boolean => !f.setUp || f.standing.noPlan || f.auditOnly

function groupOf(l: PeopleSearchListing, site: PeopleSearchReport['sites'][number], f: HomeFacts): GroupId {
  const { place } = stands(l, site, aboutOf(f))
  if (place === 'gone') return 'gone'
  if (l.returnedAt || l.status === 'reappeared') return 'back'
  if (idle(f)) return 'plain'
  if (l.status === 'found') return 'yes'
  if (place === 'sent') return l.gone === 'not_seen' ? 'unseen' : l.check?.verdict === 'listed' && l.check.finishedAt > (l.askedAt ?? 0) ? 'up' : 'asked'
  return place === 'you' ? 'you' : place === 'stuck' ? 'stuck' : 'next'
}

/** On a bad day the page says what is wrong, and of the sites only those that wait for it. The rest is one press away. */
export function shownNames(groups: readonly NameGroup[], state: HomeState, trouble: HomeFacts['trouble']): { now: NameGroup[]; behind: NameGroup[] } {
  const wait = state === 'trouble' ? (trouble?.what === 'forms' ? ['next'] : []) : state === 'paused' || state === 'withdrawn' || state === 'stopped' ? [] : null
  if (!wait) return { now: [...groups], behind: [] }
  return { now: groups.filter((g) => wait.includes(g.id)), behind: groups.filter((g) => !wait.includes(g.id)) }
}

/** The sites that show them, each once, in groups. */
export function homeNames(f: HomeFacts): NameGroup[] {
  const by = new Map<GroupId, SiteName[]>()
  for (const site of f.search?.sites ?? []) {
    const mine = site.listings.filter(sure).map((l) => ({ l, g: groupOf(l, site, f) })).sort((a, b) => ORDER.indexOf(a.g) - ORDER.indexOf(b.g))
    const [worst] = mine
    if (worst) by.set(worst.g, [...(by.get(worst.g) ?? []), { siteId: site.siteId, name: site.name, listingId: worst.l.id, pages: mine.length }])
  }
  return ORDER.flatMap((id) => (by.has(id) ? [{ id, word: WORD[id], names: by.get(id)! }] : []))
}

const pagesOf = (f: HomeFacts) => (f.search?.sites ?? []).flatMap((site) => site.listings.filter(sure).map((l) => groupOf(l, site, f)))

export function homeSaid(f: HomeFacts): HomeSaid {
  const you = f.name ?? 'you'
  const s = f.progress?.standing
  const pages = s?.pages ?? 0
  const gone = s?.pagesGone ?? 0
  const kinds = pagesOf(f)
  const count = (...g: GroupId[]) => kinds.filter((x) => g.includes(x)).length
  const say = (state: HomeState, said: string, more: string | null = null): HomeSaid => ({ state, said, more })
  const show = (n: number) => `${Num(n)} ${many(n, 'page shows', 'pages show')} ${you}`

  if (f.stoppedAt) return say('stopped', `${f.name ?? 'The person this is about'} asked us to stop ${onDay(f.stoppedAt, f.now)}.`, `Only ${f.name ?? 'they'} can allow it again, from the private link we emailed. Everything done so far is still here.`)
  if (f.revokedAt) return say('withdrawn', `You took your permission back ${onDay(f.revokedAt, f.now)}. All new work has stopped.`, f.name ? `Nothing is sent or searched for ${f.name}.` : null)
  if (f.paused && f.setUp) return say('paused', 'Everything is paused.', `Nothing is sent or searched${f.name ? ` for ${f.name}` : ''} until you start it again.`)

  const d = f.search
  if (!d?.scan) return say('not_searched', `We have not looked for ${you} yet.`, 'A search goes through sites that publish people’s names, addresses and family.')
  const settled = gone + count('up', 'asked', 'unseen', 'back', 'stuck')
  if (d.scan.status === 'running' && !settled) {
    const sites = new Set(d.sites.filter((x) => x.listings.some(sure)).map((x) => x.siteId)).size
    // The number of names that stand under it, so that the two can never differ.
    return say('searching', `We are looking for ${you} on ${nf(d.sites.length || d.scan.sitesTotal)} sites.${sites ? ` ${Num(sites)} ${many(sites, 'shows', 'show')} ${you} so far.` : ''}`)
  }
  if (f.trouble && !idle(f)) {
    const since = f.trouble.since ? ` since ${day(f.trouble.since, f.now)}` : ''
    if (f.trouble.what === 'forms') return say('trouble', `Our web forms have stopped${since}.`, 'The fault is ours, and there is nothing you need to do. Letters still go out and replies are still read.')
    if (f.trouble.what === 'letters') return say('trouble', `${upper(whose(f.name))} letters are waiting on our side.`, lettersHeld(!!s?.written || !!gone || count('up', 'asked', 'unseen') > 0))
    return say('trouble', 'Some of the work is waiting on our side.', 'The limit for paid work is reached. The rest goes on by itself when it opens again.')
  }
  const back = count('back')
  if (back && !idle(f)) {
    // Asked again: a request that went out after it came back, and nothing less.
    const returned = d.sites.flatMap((x) => x.listings.filter((l) => sure(l) && groupOf(l, x, f) === 'back'))
    const again = returned.filter((l) => SENT.has(l.status) && l.askedAt != null && l.askedAt > (l.returnedAt ?? Infinity)).length
    const open = returned.filter((l) => l.status === 'reappeared').length
    const start = `${Num(back)} ${many(back, 'page is', 'pages are')} back.`
    const it = many(back, 'it', 'them')
    if (again === back) return say('back', `${start} We have asked for ${it} again.`)
    if (again) return say('back', `${start} We have asked for ${num(again)} again.`)
    // One that failed, or needs a step nobody can take yet, is only said to be back: its own report says why.
    return say('back', open < back ? start : d.mode === 'approve' ? `${start} Shall we ask again?` : `${start} We ask for ${it} again next.`)
  }
  if (!pages) {
    const answered = d.sites.filter((x) => x.status === 'found' || x.status === 'possible' || x.status === 'not_found').length
    const maybe = d.sites.flatMap((x) => x.listings).filter((l) => l.status === 'found').length
    if (!answered) return say('nothing', 'No site gave us an answer this time.', `That says nothing about whether ${f.name ? `${f.name} is` : 'you are'} listed.`)
    const shut = d.sites.length - answered
    const silent = d.sites.filter((x) => x.status === 'error' && !x.ours)
    const by = (f: (x: (typeof silent)[number]) => boolean) => silent.filter(f).length
    const did = didInstead({ humanCheck: by((x) => x.outcome === 'captcha_failed'), wantsFirst: by((x) => !!x.wants), refused: by((x) => x.outcome === 'blocked' && !x.wants), unread: by((x) => x.outcome === 'failed') })
    return say(
      'nothing',
      maybe ? `No page is clearly ${f.name ? whose(f.name) : 'yours'}. ${Num(maybe)} may be.` : `No site that answered shows ${you}.`,
      shut ? `${nf(answered)} of ${nf(d.sites.length)} answered.${did.length ? ` ${upper(listed(did))}.` : ''}` : `All ${nf(answered)} answered.`,
    )
  }
  if (f.auditOnly) return say('audit_only', `${show(pages)} to anyone who types ${f.name ? 'the name' : 'your name'}.`)
  if (f.standing.noPlan) return say('free', `${show(pages)} to anyone who types ${f.name ? 'the name' : 'your name'}.`)
  if (!f.setUp) return say('unsigned', `${show(pages)}. Nobody has been asked to remove ${you} yet.`)

  const yes = count('yes')
  if (yes) return say('waiting_yes', `${Num(yes)} ${many(yes, 'page waits', 'pages wait')} for your yes.${gone ? ` ${Num(gone)} ${many(gone, 'other is', 'others are')} gone.` : ''}`)
  if (gone === pages) return say('all_gone', pages === 1 ? `The page that showed ${you} is gone.` : pages === 2 ? `Both pages that showed ${you} are gone.` : `All ${num(pages)} pages that showed ${you} are gone.`)
  if (gone) return say('under_way', `${Num(gone)} of the ${num(pages)} pages that showed ${you} ${many(gone, 'is', 'are')} gone.`)
  const asked = count('up', 'asked', 'unseen')
  if (!asked) return say('under_way', `${show(pages)}. We ask for ${many(pages, 'it', 'them')} to come down next.`)
  if (asked >= pages) return say('under_way', pages === 1 ? `${show(1)}. We have asked for it to come down.` : `${show(pages)}. We have asked every site to take ${you} down.`)
  return say('under_way', `${show(pages)}. We have asked for ${num(asked)} to come down.`)
}

export interface HomeNow {
  /** Changes when there is something new to say. */
  id: string
  /** What runs at this moment. Null: nothing does. */
  what: string | null
  /** On a line of its own: how the companies answered, or what comes next. */
  then: string
  /** `then` is a count of companies: it leads to them. */
  tally: boolean
  /** Sites the last search has no answer from. 0: none, or there is something better to say. */
  noAnswer: number
}

/** The quiet line at the foot: what runs, and what is known or comes next. */
export function homeNow(f: HomeFacts, state: HomeState): HomeNow {
  const you = f.name ?? 'you'
  const d = f.search
  const s = f.progress?.standing
  const line = (then: string, noAnswer = 0, l: ReturnType<typeof live> = null, tally = false): HomeNow => ({ id: l?.id ?? 'still', what: l?.busy ? l.what : null, then, tally, noAnswer })
  // The same number as the emails and Reports have.
  const waits = s ? stillInTime(s) : 0
  if (state === 'stopped' || state === 'withdrawn' || state === 'paused') return line(waits ? `Letters already sent stay sent. ${nf(waits)} ${many(waits, 'company', 'companies')} may still answer.` : 'Letters already sent stay sent.')
  if (!d?.scan) return line('')
  const l = live(d, aboutOf(f))
  if (state === 'searching') {
    const done = d.scan.sitesSearched
    return { ...line(`${done ? `${nf(done)} ${many(done, 'site is', 'sites are')} done. ` : ''}You can close this. ${f.emails ? 'We email you when it is finished.' : 'It goes on without you.'}`, 0, l), what: l?.busy ? l.what : 'Searching now.' }
  }
  if (idle(f)) return line(`Nothing is running. The search ended ${onDay(d.scan.finishedAt ?? d.scan.startedAt, f.now)}.`)
  const first = f.progress?.next.dates[0]
  // Counts of companies are figures, here as in Reports and in the emails.
  const companies = !s?.written
    ? ''
    : s.deleted
      ? `${nf(s.deleted)} ${many(s.deleted, 'company says it', 'companies say they')} deleted ${you}${waits ? `, and ${nf(waits)} still ${many(waits, 'has', 'have')} time to answer` : ''}.`
      : `${nf(s.written)} ${many(s.written, 'letter is', 'letters are')} out${first ? `. The first answers are due by ${new Date(`${first.day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}` : ''}.`
  if (l?.busy) return line(companies, 0, l, !!companies)
  const shut = d.sites.filter((x) => x.status === 'error').length
  const again = d.nextScanAt ? `We search again ${around(d.nextScanAt, f.now)}.` : ''
  const quiet = f.asked ? '' : 'Nothing needs you.'
  if (state === 'all_gone' || state === 'nothing') return line([quiet, again, shut && state === 'all_gone' ? `${Num(shut)} ${many(shut, 'site has', 'sites have')} not let us look, so we cannot speak for ${many(shut, 'it', 'them')}.` : ''].filter(Boolean).join(' '), shut && state === 'all_gone' ? shut : 0)
  return companies ? line(companies, 0, null, true) : line(again || quiet)
}
