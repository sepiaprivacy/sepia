// The investigator's case for the mock API (EXPO_PUBLIC_MOCK_CASE=1, on the web also `?case=1`): one listing in every state a
// removal can be in, a listing only a search engine showed, a card for the person's own browser, and a search that can be
// watched ("Scan now"). Everything here is invented, also what the sites are made to do.

import { HANDOVER_ANSWERS, LISTING_ANSWERS, type CaseNow, type CaseStep, type ListingFact, type PeopleSearchListing, type Task } from '@sepia/contracts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const SHA = (x: string) => x.repeat(64 / x.length)

export const MOCK_SEARCH_CARD = 'mock-task-search-beenverified'
export const MOCK_WEB_CARD = 'mock-task-web'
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
export function mockFacts(l: Pick<PeopleSearchListing, 'verdict' | 'age' | 'locations'>, home: string): ListingFact[] {
  const born = String(new Date().getFullYear() - 38)
  const city = l.locations[0] ?? null
  return l.verdict === 'match'
    ? [
        { kind: 'name', effect: 'agrees', ours: null, shown: null },
        { kind: 'age', effect: 'agrees', ours: born, shown: String(l.age) },
        { kind: 'current_city', effect: 'agrees', ours: home, shown: city },
        { kind: 'relative', effect: 'agrees', ours: 'Sam Rivera', shown: 'Sam Rivera' },
      ]
    : [
        { kind: 'age', effect: 'conflicts', ours: born, shown: String(l.age) },
        { kind: 'region', effect: 'hint', ours: home, shown: city },
      ]
}

/** The listing of a site that asks for a human check, as a search engine showed it. */
export const mockShownBy = (name: string, where: string, at: number, screenshotUrl: string): PeopleSearchListing['shownBy'] => ({
  engine: 'Google', query: `"${name}" "${where}" site:whitepages.com`, at, title: `${name}, Age 38 in ${where} | Whitepages`, snippet: `View ${name}'s current address and phone in ${where}. Also lived in Fresno. Related to Sam Rivera.`, screenshotUrl, screenshotSha256: SHA('9b2d'), textSha256: SHA('41ce'),
})

/** `searching`: how far the watched search is, 0 to 1; null when none runs. */
export function mockCaseNow(o: { name: string; where: string; searching: number | null; scannedAt: number; listings: { id: string; siteId: string; status: string }[] }): CaseNow {
  const now = Date.now()
  const step = (id: string, kind: CaseStep['kind'], siteId: string | null, state: CaseStep['state'], at: number, what: string, why: string, result: string | null = null, listingId: string | null = null, chosenBy: CaseStep['chosenBy'] = 'lead'): CaseStep => ({ id: `mock-step-${id}`, kind, siteId, listingId, what, why, chosenBy, state, at, result })
  const of = (id: string) => o.listings.find((l) => l.id === id)
  const { name, where, scannedAt: t } = o
  const early = o.searching !== null && o.searching < 0.5
  const running: CaseStep[] =
    o.searching === null
      ? []
      : [
          early
            ? step('n1', 'search_site', 'spokeo', 'now', now, `Searching Spokeo for ${name} in ${where}`, 'It answers often, and a listing there usually shows an age and relatives.')
            : step('n2', 'web_search', null, 'now', now, `Searching the web for ${name} with ${where}, on Whitepages and BeenVerified`, 'Both sites turned our browser away, so a search engine may show their pages.'),
          step('n3', 'open_listing', 'searchpeoplefree', 'next', now, "Reading the SearchPeopleFree listing's own page", 'The city differs and no relative is shown. Its own page may settle it.'),
          step('n4', 'search_site', 'checkpeople', 'next', now, `Searching CheckPeople for ${name} in Fresno, CA`, 'The SearchPeopleFree listing shows Fresno, CA, and no site was asked for it yet.'),
        ]
  const later = [
    of('mock-lst-0005')?.status === 'awaiting_email' ? step('l1', 'recheck', 'peoplefinders', 'later', now + 2 * DAY, 'Look whether the PeopleFinders listing is gone', 'The form went out and no email came. A look comes before anything is sent again.', null, 'mock-lst-0005') : null,
    step('l2', 'recheck', 'advancedbackgroundchecks', 'later', now + 5 * DAY, 'Look whether the AdvancedBackgroundChecks listing is gone', 'It did not let us look the last time. A week often helps.', null, 'mock-lst-0008'),
  ].filter((x) => x !== null)
  const done = [
    step('d1', 'ask_person', 'spokeo', 'done', t + 26 * 60_000, 'Asked about a listing on Spokeo', 'Age, city and a relative fit. Only a yes is missing.', 'The question waits for your answer.'),
    step('d2', 'web_search', null, 'done', t + 21 * 60_000, `Searched the web for ${name} with ${where}, on Whitepages`, 'Whitepages asked for a human check, so a search engine may show its page.', '1 page that may be about you.'),
    step('d3', 'open_listing', 'searchpeoplefree', 'done', t + 17 * 60_000, "Read the SearchPeopleFree listing's own page", 'The city differs and no relative is shown. Its own page may settle it.', 'Still not clear whether it is you.'),
    step('d4', 'hand_over_removal', 'usphonebook', 'done', t + 15 * 60_000, "Got US Phone Book's removal form ready for your own browser", 'The form asked us for a human check. Your own browser is usually let in.', 'There is a card for you.'),
    step('d5', 'recheck', 'peoplesearchnow', 'done', t + 12 * 60_000, 'Looked whether the PeopleSearchNow listing is gone', 'The site confirmed the request ten days ago.', 'Gone, and a new search of the site did not show you either.'),
    step('d6', 'search_site', 'whitepages', 'failed', t + 9 * 60_000, `Searched Whitepages for ${name} in ${where}`, 'This site was not searched yet.', 'It asked for a human check, and we stop there.', null, 'code'),
    step('d7', 'search_site', 'searchpeoplefree', 'done', t + 6 * 60_000, `Searched SearchPeopleFree for ${name}`, 'It answers often and needs no city.', '1 listing that may be you.'),
    step('d8', 'search_site', 'spokeo', 'done', t + 3 * 60_000, `Searched Spokeo for ${name} in ${where}`, 'It answers often, and a listing there usually shows an age and relatives.', '1 listing that fits you.'),
    step('d9', 'search_site', 'checkpeople', 'done', t + 60_000, `Searched CheckPeople for ${name} in ${where}`, 'This site was not searched yet.', 'It showed no match.', null, 'code'),
  ]
  const cards: CaseNow['cards'] = [
    ...(st.searchDone ? [] : [{ taskId: MOCK_SEARCH_CARD, kind: 'search' as const, title: 'Look for yourself on BeenVerified?', siteId: 'beenverified', listingId: null }]),
    ...(st.formDone ? [] : [{ taskId: MOCK_FORM_CARD, kind: 'removal' as const, title: 'US Phone Book needs your own browser', siteId: 'usphonebook', listingId: 'mock-lst-0006' }]),
    ...(st.web === null ? [{ taskId: MOCK_WEB_CARD, kind: 'web' as const, title: WEB_CARD.title, siteId: null, listingId: null }] : []),
  ]
  const asks = cards.length > 0 || o.listings.some((l) => l.status === 'found')
  return { state: running.length ? 'working' : asks ? 'needs_you' : 'quiet', now: running, later, done: o.searching === null ? done : done.slice(4), cards, web: { engines: ['Google', 'Startpage'], answer: st.web } }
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
      outcomes: { [HANDOVER_ANSWERS.nothing]: 'Sepia notes that you saw nothing on BeenVerified. That does not prove you are not listed.', [HANDOVER_ANSWERS.skip]: 'Sepia does not ask about BeenVerified again for some months.' },
    },
    {
      id: MOCK_FORM_CARD, ref: null, kind: 'form_blocked', status: st.formDone ? 'done' : 'open', createdAt: at - HOUR,
      title: 'US Phone Book needs your own browser',
      body: "US Phone Book's removal form asked our browser for a human check, and we do not get around those. Yours is usually let in. Open the form, fill in what is below, send it, and tell us.",
      options: [LISTING_ANSWERS.done, HANDOVER_ANSWERS.couldNot],
      link: { label: "Open US Phone Book's removal form", url: 'https://www.usphonebook.com/opt-out' },
      handover: { links: [{ label: 'See the listing', url: 'https://www.usphonebook.com/' }], values: [{ label: 'Name', value: name }, { label: 'Your Sepia email address', value: 'jordan.k7x2@sepia-mail.com' }, { label: 'City', value: city! }, { label: 'State', value: state ?? '' }], paste: null },
      outcomes: { [LISTING_ANSWERS.done]: "Sepia records that you sent it, watches for US Phone Book's email and looks at the listing in a few days.", [HANDOVER_ANSWERS.couldNot]: 'Sepia notes that and looks for another way, such as a letter to the company.' },
    },
    { id: MOCK_WEB_CARD, ref: null, kind: 'question', status: st.web === null ? 'open' : 'done', createdAt: at - 2 * HOUR, ...WEB_CARD },
  ]
  return cards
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
