// What a people-search site did when it was searched, in words, and the proof behind it. Apart from how it is drawn, so
// it can be tested. Finding no match never becomes "not on this site": a search shows what one page said on one day.

import type { PeopleSearchAttempt, PeopleSearchPageCheck, PeopleSearchSiteRow, SearchOutcome, SearchWhy } from '@sepia/contracts'
import { shortDate, stamp } from './format'

type Tone = 'warn' | 'bad' | 'neutral'

/** How one search ended. `found` is about the page and not about the person: whether it is them is the listing's question. */
export const OUTCOME: Record<SearchOutcome, string> = {
  found: 'Showed people',
  none: 'No match shown',
  captcha_failed: 'Asked for a human check',
  blocked: 'Turned us away',
  failed: 'Could not be read',
}

/** Not turned away: let in, and asked for something Sepia does not give. */
const WANTS: Partial<Record<SearchWhy, string>> = {
  wants_agreement: 'Wants an agreement',
  wants_email: 'Wants an email address',
  wants_card: 'Wants a payment card',
  wants_account: 'Wants an account',
  left_site: 'Sends you to another company',
}

/** Sepia's own browser or model was down: not one of the five, and nothing the site did. */
const OURS = 'Sepia could not search'

/** One sentence for each reason the browser gives, when no sentence on the page says it. */
const WHY: Record<SearchWhy, string> = {
  not_opened: 'The page could not be opened.',
  timed_out: 'The search ran out of time.',
  cut_off: 'The search was stopped because it took too long.',
  broke: 'Sepia’s browser stopped with an error during the search.',
  no_model: 'Plain code found no answer on the page, and no model was set up to read it.',
  no_answer: 'The page opened. Nothing on it was an answer we know how to read.',
  captcha_box: 'There is a CAPTCHA box on the page, and no answer we know how to read.',
  no_link: 'The page listed people, without a page of their own that can be opened.',
  check_form: 'The page is a human check: it holds nothing but the check itself.',
  page_title: 'The title of the page says so.',
  http_status: 'The site refused with an HTTP error code.',
  wants_agreement: 'The site wants a legal agreement accepted before it shows anything. Sepia does not accept one for you.',
  wants_email: 'The site wants an email address before it shows anything. Sepia did not give it yours.',
  wants_card: 'The site wants a payment card before it shows anything.',
  wants_account: 'The site wants an account before it shows anything.',
  left_site: 'The site sends the search on to another company. That page was not opened.',
}

/** A site's result in a list. `searching`: a scan is running, so a site that waits is about to be searched. */
export function siteResult(s: Pick<PeopleSearchSiteRow, 'status' | 'outcome' | 'ours' | 'unanswered'> & Partial<Pick<PeopleSearchSiteRow, 'attempts'>>, name: string | null, searching = false): { label: string; tone: Tone } {
  const you = name ?? 'you'
  switch (s.status) {
    case 'found':
      return { label: `Looks like ${you}`, tone: 'bad' }
    case 'possible':
      return { label: `May be ${you}`, tone: 'warn' }
    case 'pending':
      return { label: searching ? 'Searching…' : 'Not searched yet', tone: 'neutral' }
    case 'skipped':
      return { label: 'Not searched', tone: 'neutral' }
    case 'not_found':
      // One search that was answered does not speak for one that was not. The note names both.
      if (s.unanswered?.length) return { label: 'Partly searched', tone: 'neutral' }
      return { label: s.outcome === 'none' ? OUTCOME.none : s.outcome === 'found' ? `None clearly ${you}` : 'No clear match', tone: 'neutral' }
    case 'error':
      if (s.ours) return { label: OURS, tone: 'neutral' }
      const wants = s.outcome === 'blocked' ? deciding({ attempts: s.attempts ?? [], outcome: s.outcome })?.why : null
      if (wants && WANTS[wants]) return { label: WANTS[wants]!, tone: 'neutral' }
      // An older API does not say which of the three it was.
      return { label: s.outcome && s.outcome !== 'found' && s.outcome !== 'none' ? OUTCOME[s.outcome] : 'No answer', tone: 'neutral' }
  }
}

/** The result is from an earlier search: a newer one could not be read, or did not show the people listed here. */
export function sinceThen(s: Pick<PeopleSearchSiteRow, 'status' | 'outcome' | 'ours' | 'latest'> & Partial<Pick<PeopleSearchSiteRow, 'searchedAt' | 'listings'>>): string | null {
  if (s.latest) return `Latest search on ${shortDate(s.latest.at)}: ${s.latest.ours ? 'Sepia could not search' : OUTCOME[s.latest.outcome].toLowerCase()}. This result is from ${s.searchedAt ? shortDate(s.searchedAt) : 'an earlier one'}.`
  if ((s.status !== 'found' && s.status !== 'possible') || !s.outcome || s.outcome === 'found') return null
  // Found without the site: a search engine showed it, or the person gave its address.
  const up = (s.listings ?? []).filter((l) => l.status !== 'removed' && l.status !== 'rejected')
  if (up.length && up.every((l) => l.shownBy || l.givenByYou)) return `The site itself: ${s.ours ? 'Sepia could not search' : OUTCOME[s.outcome].toLowerCase()}. What is listed here comes from ${up.every((l) => l.givenByYou) ? 'you' : 'a search engine'}.`
  return `Latest search: ${s.ours ? 'Sepia could not search' : OUTCOME[s.outcome].toLowerCase()}. What is listed here is from an earlier one.`
}

/** Is there anything to open for this site? */
export const hasProof = (s: Pick<PeopleSearchSiteRow, 'status' | 'attempts' | 'searchedAt' | 'resultsScreenshotUrl'>): boolean =>
  // A site that waits its turn has a date too, and no search behind it.
  !!(s.attempts?.length || s.resultsScreenshotUrl || (s.searchedAt && s.status !== 'pending' && s.status !== 'skipped'))

/**
 * The search that decided the site's result: its picture is shown at once, the others on request. The first that showed
 * people, and otherwise the last that ended the way the site did.
 */
export function deciding(s: Pick<PeopleSearchSiteRow, 'attempts' | 'outcome'>): PeopleSearchAttempt | undefined {
  const same = (s.attempts ?? []).filter((a) => a.outcome === s.outcome)
  return (s.outcome === 'found' ? same[0] : same.at(-1)) ?? s.attempts?.at(-1)
}

const BROWSER: Record<string, string> = {
  local: 'The browser that comes with Sepia',
  agentcore: 'A hosted browser (Amazon Bedrock AgentCore)',
  own: 'The browser on your computer',
  cdp: 'A hosted browser',
}

export interface ProofFact {
  k: string
  v: string
  /** A web address that can be opened. */
  url?: string
  /** For somebody who checks the record itself. It is shown on request. */
  technical?: true
}

/** One search as facts. What was not recorded is said to be missing, never guessed. */
export function proofFacts(a: PeopleSearchAttempt, domain: string): ProofFact[] {
  // Without a browser named, the browser service sent no record of its own: a missing field then means "unknown".
  const recorded = a.browser !== null
  const seconds = Math.max(1, Math.round((a.finishedAt - a.startedAt) / 1000))
  const said = a.answer
    ? `“${a.answer}”`
    : a.outcome === 'found'
      ? a.screenshotSha256 && !a.screenshotUrl
        ? 'Deleted with the screenshot. It can describe other people.'
        : 'No line is kept.'
      : recorded
        ? 'Nothing we could take as an answer.'
        : 'Not recorded.'
  const unsent = a.nameSent === false
  return [
    { k: 'Result', v: a.ours ? 'Sepia’s own browser or model was down. This says nothing about the site.' : `${a.why && WANTS[a.why] ? WANTS[a.why] : OUTCOME[a.outcome]}.` },
    ...(a.why && !a.ours ? [{ k: 'Why', v: WHY[a.why] }] : []),
    ...(unsent
      ? [{ k: 'Name to search', v: a.searchedName }, { k: 'Search', v: 'Not sent. It ended before the site was given the name.' }]
      : [{ k: 'Name searched', v: a.searchedName }, { k: 'Place searched', v: a.searchedPlace ?? (a.nameSent ? 'None. The site was asked for the name only.' : 'Not recorded.') }]),
    { k: 'Time', v: `${stamp(a.startedAt)}, took ${seconds} second${seconds === 1 ? '' : 's'}` },
    { k: 'Opened', v: a.startUrl, technical: true as const },
    { k: 'Reached', technical: true as const, ...(a.finalUrl ? { v: a.finalUrl, ...(/^https:\/\//i.test(a.finalUrl) ? { url: a.finalUrl } : null) } : { v: recorded ? 'No page was reached.' : 'Not recorded.' }) },
    ...(a.finalUrl && !a.reached ? [{ k: 'Note', v: `That address is not on ${domain}, so this is not the site’s own answer.` }] : []),
    ...(a.pageTitle ? [{ k: 'Page title', v: a.pageTitle, technical: true as const }] : []),
    ...(a.httpStatus && a.httpStatus >= 400 ? [{ k: 'HTTP status', v: `The site answered with HTTP ${a.httpStatus}.`, technical: true as const }] : []),
    { k: 'The page said', v: said },
    ...(a.browser ? [{ k: 'Browser', v: BROWSER[a.browser] ?? a.browser, technical: true as const }] : []),
  ]
}

const VERDICT: Record<PeopleSearchPageCheck['verdict'], string> = {
  gone: 'Gone. The page says so and names nobody with this surname.',
  listed: 'Still there. The page names the person.',
  unreadable: 'Not proven. The page could not be read, or did not say either way.',
}

/** The last look at a listing's own page after an opt-out, as facts. */
export function checkFacts(k: PeopleSearchPageCheck): ProofFact[] {
  return [
    { k: 'Its own page', v: VERDICT[k.verdict] },
    { k: 'Checked', v: stamp(k.finishedAt) },
    { k: 'Reached', technical: true as const, ...(k.finalUrl ? { v: k.finalUrl, ...(/^https:\/\//i.test(k.finalUrl) ? { url: k.finalUrl } : null) } : { v: 'No page could be read.' }) },
    { k: 'The page said', v: k.answer ? `“${k.answer}”` : k.verdict === 'listed' ? 'No line is kept. It can describe other people.' : 'Nothing that settles it.' },
  ]
}

/** The searches of a site by scan, oldest first: two scans' searches are not "1 of 2" and "2 of 2". */
export function byScan(attempts: readonly PeopleSearchAttempt[]): PeopleSearchAttempt[][] {
  const groups = new Map<string, PeopleSearchAttempt[]>()
  for (const a of attempts) groups.set(a.scanId ?? '', [...(groups.get(a.scanId ?? '') ?? []), a])
  return [...groups.values()]
}
