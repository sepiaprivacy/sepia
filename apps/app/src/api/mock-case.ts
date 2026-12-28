// The investigator's case for the mock API, one scene at a time (EXPO_PUBLIC_MOCK_CASE=middle, on the web also `?case=middle`;
// the scenes are `MOCK_SCENES` in src/lib/config.ts). Everything here is invented, also what the sites are made to do.

import { HANDOVER_ANSWERS, LISTING_ANSWERS, type CaseNow, type CaseStep, type ListingFact, type PeopleSearchListing, type PeopleSearchSiteRow, type Task } from '@sepia/contracts'
import { config } from '../lib/config'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const SHA = (x: string) => x.repeat(64 / x.length)

export const MOCK_SEARCH_CARD = 'mock-task-search-beenverified'
export const MOCK_WEB_CARD = 'mock-task-web'
export const MYLIFE_TASK = 'mock-task-mylife-birth-year'
export const MOCK_FORM_CARD = 'mock-task-form-usphonebook'

const st = { searchDone: false, formDone: false, web: null as boolean | null }

/** As apps/api/src/investigator.ts writes it. */
const WEB_CARD = {
  title: 'May we search Google and Startpage for you?',
  body: 'Some people-search sites do not let us in, but Google and Startpage can show their pages about you. If you say yes, we search there, and they see your name and, where it helps, your cities, your age and the relatives you named. If you say no or do not answer, we leave them out. You can change your answer later in Settings, under “Details for people-search sites”.',
  options: ['Yes, search there', 'No, leave search engines out'],
  outcomes: { 'Yes, search there': 'We search there a few times and show you what we find.', 'No, leave search engines out': 'We do not search there. Everything else goes on.' },
}

/** What a listing shows beside what the person gave, for the question about it. */
export function mockFacts(l: Pick<PeopleSearchListing, 'verdict' | 'age' | 'locations'>, home: string, birthYear: number | null): ListingFact[] {
  const born = birthYear === null ? null : String(birthYear)
  const city = l.locations[0] ?? null
  return l.verdict === 'match'
    ? [
        { kind: 'name', effect: 'agrees', ours: null, shown: null },
        { kind: 'age', effect: born ? 'agrees' : 'hint', ours: born, shown: String(l.age) },
        { kind: 'current_city', effect: 'agrees', ours: home, shown: city },
        { kind: 'relative', effect: 'agrees', ours: 'Sam Rivera', shown: 'Sam Rivera' },
      ]
    : [
        { kind: 'age', effect: born ? 'conflicts' : 'hint', ours: born, shown: String(l.age) },
        { kind: 'region', effect: 'hint', ours: home, shown: city },
      ]
}

/** The listing of a site that asks for a human check, as a search engine showed it. */
export const mockShownBy = (name: string, where: string, at: number, screenshotUrl: string): PeopleSearchListing['shownBy'] => ({
  engine: 'Google', query: `"${name}" "${where}" site:whitepages.com`, at, title: `${name}, Age 38 in ${where} | Whitepages`, snippet: `View ${name}'s current address and phone in ${where}. Also lived in Fresno. Related to Sam Rivera.`, screenshotUrl, screenshotSha256: SHA('9b2d'), textSha256: SHA('41ce'),
})

const RESULT: Record<NonNullable<PeopleSearchSiteRow['outcome']>, string> = { found: '1 listing that may be you.', none: 'It showed no match.', captcha_failed: 'It asked for a human check, and we stop there.', blocked: 'The site did not let us in.', failed: 'The page could not be read.' }

export function mockCaseNow(o: { name: string; where: string; running: boolean; scannedAt: number; sites: PeopleSearchSiteRow[] }): CaseNow {
  const now = Date.now()
  const step = (id: string, kind: CaseStep['kind'], siteId: string | null, state: CaseStep['state'], at: number, what: string, why: string | null, result: string | null = null, listingId: string | null = null, chosenBy: CaseStep['chosenBy'] = 'lead'): CaseStep => ({ id: `mock-step-${id}`, kind, siteId, listingId, what, why, chosenBy, state, at, result })
  const { name, where, scannedAt: t } = o
  const middle = config.mockCase === 'middle'
  const pending = o.sites.filter((s) => s.status === 'pending')
  const [first, second, third] = pending
  const running: CaseStep[] = !o.running || !first
    ? []
    : middle
      ? [
          step('n1', 'search_site', first.siteId, 'now', now, `Searching ${first.name} for ${name} in Fresno, CA`, 'One listing that may be you shows Fresno, so we are checking there too.'),
          step('n2', 'open_listing', 'searchpeoplefree', 'next', now, "Reading the SearchPeopleFree listing's own page", 'The city differs and no relative is shown. Its own page may settle it.'),
        ]
      : [first, second, third].flatMap((s, i) => (s ? [step(`n-${s.siteId}`, 'search_site', s.siteId, i ? 'next' : 'now', now, `Searching ${s.name} for ${name} in ${where}`, null)] : []))
  const listings = o.sites.flatMap((s) => s.listings)
  const has = (id: string, ...status: string[]) => listings.some((l) => l.id === id && status.includes(l.status))
  const later = [
    has('mock-lst-0005', 'awaiting_email') ? step('l1', 'recheck', 'peoplefinders', 'later', now + 2 * DAY, 'Check whether the PeopleFinders listing is gone', 'The form went out and no email came. We check before anything is sent again.', null, 'mock-lst-0005') : null,
    middle && has('mock-lst-0001', 'submitted') ? step('l3', 'recheck', 'spokeo', 'later', now + 4 * DAY, 'Check whether the Spokeo listing is gone', 'The site takes about ten days.', null, 'mock-lst-0001') : null,
    has('mock-lst-0008', 'submitted') ? step('l2', 'recheck', 'advancedbackgroundchecks', 'later', now + 5 * DAY, 'Check whether the AdvancedBackgroundChecks listing is gone', 'The site did not let us in the last time. A week often helps.', null, 'mock-lst-0008') : null,
  ].filter((x) => x !== null)
  const searches = o.sites
    .filter((s) => s.outcome && s.attempts?.length)
    .map((s, i) => step(`s-${s.siteId}`, 'search_site', s.siteId, s.status === 'error' ? 'failed' : 'done', s.attempts!.at(-1)!.finishedAt + i * 90_000, `Searched ${s.name} for ${name} in ${where}`, null, s.outcome === 'found' && s.listings.some((l) => l.status !== 'found') ? '1 listing that fits you.' : RESULT[s.outcome!], null, i % 3 === 1 ? 'code' : 'lead'))
    .map((s) => ({ ...s, at: Math.min(s.at, now - 20_000) }))
  const before = middle
    ? [
        step('d1', 'recheck', 'checkpeople', 'done', now - DAY, 'Checked whether the CheckPeople listing is gone', 'Eight days have passed since the form went out.', 'That page no longer shows you.', 'mock-lst-0007'),
        step('d2', 'opt_out', 'peoplefinders', 'done', now - DAY - HOUR, "Sent PeopleFinders's removal form", 'This listing was approved for removal.', 'It went out. The site needs some days.', 'mock-lst-0005'),
        step('d3', 'recheck', 'advancedbackgroundchecks', 'failed', now - DAY - 2 * HOUR, 'Tried to check whether the AdvancedBackgroundChecks listing is gone', 'Five days have passed since the form went out.', 'The site did not let us in.', 'mock-lst-0008'),
        step('d4', 'hand_over_removal', 'usphonebook', 'done', now - 2 * DAY, "Got US Phone Book's removal form ready for your own browser", 'The form asked us for a human check. Your own browser is usually let in.', 'There is a card for you.', 'mock-lst-0006'),
        step('d5', 'recheck', 'peoplesearchnow', 'done', now - 2 * DAY - HOUR, 'Checked whether the PeopleSearchNow listing is gone', 'The site confirmed the request ten days ago.', 'That page no longer shows you.', 'mock-lst-0004'),
        step('d6', 'opt_out', 'spokeo', 'done', now - 7 * DAY, "Sent Spokeo's removal form", 'This listing was approved for removal.', 'It went out. The site needs some days.', 'mock-lst-0001'),
      ]
    : config.mockCase === 'closed'
      ? [step('d7', 'web_search', null, 'done', t + 22 * 60_000, `Searched the web for ${name} with ${where}, on Whitepages`, 'Whitepages asked for a human check, so a search engine may show its page.', '1 page that may be about you.')]
      : []
  const cards: CaseNow['cards'] = [
    ...(middle && !st.formDone ? [{ taskId: MOCK_FORM_CARD, kind: 'removal' as const, title: "Send US Phone Book's removal form yourself", siteId: 'usphonebook', listingId: 'mock-lst-0006' }] : []),
    ...(middle && has('mock-lst-0003', 'manual') ? [{ taskId: MYLIFE_TASK, kind: 'removal' as const, title: 'MyLife won’t remove you without your birth year. Add it?', siteId: 'mylife', listingId: 'mock-lst-0003' }] : []),
    ...(config.mockCase === 'closed' && st.web === null ? [{ taskId: MOCK_WEB_CARD, kind: 'web' as const, title: WEB_CARD.title, siteId: null, listingId: null }] : []),
    ...(config.mockCase === 'closed' && !st.searchDone ? [{ taskId: MOCK_SEARCH_CARD, kind: 'search' as const, title: 'Look for yourself on BeenVerified?', siteId: 'beenverified', listingId: null }] : []),
  ]
  const asks = cards.length > 0 || listings.some((l) => l.status === 'found')
  return { state: running.length ? 'working' : o.running ? 'deciding' : asks ? 'needs_you' : 'quiet', now: running, later, done: [...searches, ...before].sort((a, b) => b.at - a.at), cards, web: { engines: ['Google', 'Startpage'], answer: st.web } }
}

export const mockFormDone = () => st.formDone
export const mockSaveWeb = (v: boolean) => (st.web = v)

export function mockCaseTasks(name: string, where: string): Task[] {
  const at = Date.now() - 5 * HOUR
  const [city, state] = where.split(', ')
  const q = encodeURIComponent(`"${name}" "${where}" site:beenverified.com`)
  const cards: Task[] = [
    {
      id: MOCK_SEARCH_CARD, ref: null, kind: 'question', status: st.searchDone ? 'done' : 'open', createdAt: at,
      title: 'Look for yourself on BeenVerified?',
      body: "BeenVerified does not let Sepia's browser search it. Your own browser is usually let in. Open the ready search below. If you see a listing that is you, copy its web address and paste it here. Sepia checks it and starts the removal once you confirm it.",
      options: [HANDOVER_ANSWERS.nothing, HANDOVER_ANSWERS.skip],
      link: { label: 'Search BeenVerified', url: 'https://www.beenverified.com/' },
      handover: { links: [{ label: 'Search for BeenVerified pages on Google', url: `https://www.google.com/search?q=${q}` }], values: [], paste: { site: 'BeenVerified', domain: 'beenverified.com' } },
      outcomes: { [HANDOVER_ANSWERS.nothing]: 'We note that you saw nothing on BeenVerified. That does not prove you are not listed.', [HANDOVER_ANSWERS.skip]: 'We do not ask about BeenVerified again for some months.' },
    },
    {
      id: MOCK_FORM_CARD, ref: null, kind: 'form_blocked', status: st.formDone ? 'done' : 'open', createdAt: at - HOUR,
      title: "Send US Phone Book's removal form yourself",
      body: "US Phone Book does not let Sepia's browser finish its removal form, and Sepia does not get around that. Your own browser is usually let in. Open the form, use the details below, and send it. If it asks for an email address, use your Sepia address: Sepia then sees the confirmation and takes care of it.",
      options: [LISTING_ANSWERS.done, HANDOVER_ANSWERS.couldNot],
      link: { label: "Open US Phone Book's removal form", url: 'https://www.usphonebook.com/opt-out' },
      handover: { links: [{ label: 'See the listing', url: 'https://www.usphonebook.com/' }], values: [{ label: 'Name', value: name }, { label: 'Your Sepia email address', value: 'jordan.k7x2@sepia-mail.com' }, { label: 'City', value: city! }, { label: 'State', value: state ?? '' }], paste: null },
      outcomes: { [LISTING_ANSWERS.done]: "We note that you sent it, watch for US Phone Book's email and check the listing in a few days.", [HANDOVER_ANSWERS.couldNot]: 'We note that and look for another way, such as a letter to the company.' },
    },
    { id: MOCK_WEB_CARD, ref: null, kind: 'question', status: st.web === null ? 'open' : 'done', createdAt: at - 2 * HOUR, ...WEB_CARD },
  ]
  const here = config.mockCase === 'middle' ? [MOCK_FORM_CARD] : config.mockCase === 'closed' ? [MOCK_SEARCH_CARD, MOCK_WEB_CARD] : []
  return cards.filter((t) => here.includes(t.id))
}

/** Null: not one of these cards, or not an address on its site. */
export function mockPaste(id: string, url: string): 'ok' | 'not_a_listing' | null {
  if (id !== MOCK_SEARCH_CARD || st.searchDone) return null
  if (!/^https:\/\/(www\.)?beenverified\.com\/.+/.test(url)) return 'not_a_listing'
  st.searchDone = true
  return 'ok'
}

export function mockCloseCaseTask(id: string, answer?: string): boolean {
  if (id === MOCK_SEARCH_CARD) st.searchDone = true
  else if (id === MOCK_FORM_CARD) st.formDone = true
  else if (id === MOCK_WEB_CARD) st.web = answer === WEB_CARD.options[0]
  else return false
  return true
}
