// What a page proves. Pure functions: is a listing really gone, and do the sites' result pages show a name is common.
// "Removed" is the product's strongest claim, so it is made only on positive evidence and never on a page that merely
// failed to show the person (a block page, an error, a redirect to the home page, a page that had not loaded).

import type { SearchCandidate } from '@sepia/contracts'
import { nameReadings, nameStrength, normalizeText, parsePlace, surnameCore, type MatchProfile } from '@sepia/core'

/** A page that turned the browser away or broke says nothing about the listing. Matched on normalized text. */
const BLOCKED = /\b(access denied|forbidden|blocked|unable to access|request(ed url)? was rejected|support id|too many requests|rate limit|unusual traffic|verify(ing)? (that )?you are (a )?human|security (check|verification)|connection is secure|are you a robot|captcha|just a moment|checking your browser|enable javascript|temporarily unavailable|service unavailable|bad gateway|gateway time ?out|internal server error|something went wrong|try again later|sign in to|log in to)\b/

/**
 * How sites commonly say a record is not there any more. Each phrase names the page or the record: a bare "404" is
 * also an area code and a house number, and "not found" or "was removed" stand in search hints, footers and FAQs.
 * Matched on normalized text (no punctuation, so "couldn't" is "couldn t").
 */
const THING = '(page|record|listing|profile|report|person)'
const GONE = new RegExp(
  '\\b(' +
    [
      'error 404',
      '404 error',
      '404 (page )?not found',
      'page (was )?not found',
      'page (can ?not|can t|could not|couldn t) be found',
      `(this|that|the) ${THING} (is )?no longer (available|exists?)`,
      `this ${THING} (has been|was) (removed|deleted)`,
      `${THING} you (requested|are looking for) (has been|was) (removed|deleted)`,
      `${THING} (is )?(unavailable|not available)`,
      'no records? found',
      `(could ?n t|could not) find (that|this|the) ${THING}`,
      `${THING} (does ?n t|does not) exist`,
    ].join('|') +
    ')\\b',
)
/**
 * The common phrases only count on a page that says little else. A home page, a search page or a half-loaded listing
 * carries enough other text for one of them to turn up by chance; on such a page only the site's own wording counts.
 */
const SHORT_PAGE = 400

export type PageState = 'gone' | 'listed' | 'unreadable'

/** Is this the address that was asked for? Scheme, "www.", a trailing slash and a fragment do not make another page. */
export function samePage(a: string, b: string): boolean {
  const norm = (u: string) => u.trim().split('#')[0]!.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

/**
 * What a listing's own page says after an opt-out.
 * - listed: it still names the person.
 * - gone: it was read, it says in the site's words that the record is not there, and it names nobody of that surname.
 * - unreadable: anything else. Nothing is claimed, and the listing stays "submitted, checking".
 *
 * `moved`: the browser ended on another address than the listing's (a redirect to the home page or a search page), or
 * the address it ended on is not known. Then only the site's own wording (catalog `goneText`) is proof.
 */
export function listingPageState(text: string, names: readonly string[], site: { goneText?: readonly string[] } = {}, moved = false): PageState {
  const page = normalizeText(text)
  const words = new Set(page.split(' '))
  const people = names.flatMap(nameReadings)
  // The surname without its particles: a page that shows "Maria Cruz" still shows Maria de la Cruz.
  const shows = (last: string[]) => surnameCore(last).every((part) => words.has(part)) || words.has(last.join(''))
  if (people.some((p) => shows(p.last))) return people.some((p) => words.has(p.first) && shows(p.last)) ? 'listed' : 'unreadable'
  if (BLOCKED.test(page)) return 'unreadable'
  const siteSays = (site.goneText ?? []).some((t) => normalizeText(t).length > 3 && page.includes(normalizeText(t)))
  if (siteSays) return 'gone'
  return !moved && page.length <= SHORT_PAGE && GONE.test(page) ? 'gone' : 'unreadable'
}

/** The line of the page that shows the verdict, to keep as proof. Null: none does. At most 200 characters. */
export function listingPageLine(text: string, names: readonly string[], site: { goneText?: readonly string[] }, verdict: PageState): string | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const phrases = (site.goneText ?? []).map(normalizeText).filter((t) => t.length > 3)
  const says =
    verdict === 'gone'
      ? (l: string) => phrases.some((t) => l.includes(t)) || GONE.test(l)
      : verdict === 'listed'
        ? (l: string) => names.flatMap(nameReadings).some((p) => l.split(' ').includes(p.first) && surnameCore(p.last).every((part) => l.includes(part)))
        : () => false
  return lines.find((l) => says(normalizeText(l)))?.slice(0, 200) ?? null
}

/**
 * Do the result pages themselves show that many people share the name? Any one site listing five or more people
 * with exactly this name, or two in the customer's own city, is enough, and it then holds for every site: a page that
 * happened to show a single namesake does not make the name rare. Used together with the bundled name-frequency list.
 */
export function pagesShowManyNamesakes(profile: Pick<MatchProfile, 'legalName' | 'otherNames' | 'city'>, perSite: readonly (readonly SearchCandidate[])[]): boolean {
  const names = [profile.legalName, ...(profile.otherNames ?? [])]
  const city = profile.city ? normalizeText(profile.city) : null
  return perSite.some((candidates) => {
    const same = candidates.filter((c) => names.some((n) => nameStrength(n, c.name) === 2))
    return same.length >= 5 || (!!city && same.filter((c) => c.locations.some((l) => parsePlace(l).city === city)).length >= 2)
  })
}
