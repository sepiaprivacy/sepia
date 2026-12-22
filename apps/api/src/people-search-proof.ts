// What a page proves. Pure functions: is a listing really gone, and do the sites' result pages show a name is common.
// "Removed" is the product's strongest claim, so it is made only on positive evidence and never on a page that merely
// failed to show the person (a block page, an error, a redirect to the home page, a page that had not loaded).

import type { SearchCandidate } from '@sepia/contracts'
import { nameParts, nameStrength, normalizeText, parsePlace, type MatchProfile } from '@sepia/core'

/** A page that turned the browser away or broke says nothing about the listing. Matched on normalized text. */
const BLOCKED = /\b(access denied|forbidden|too many requests|rate limit|unusual traffic|verify you are (a )?human|are you a robot|captcha|just a moment|checking your browser|enable javascript|temporarily unavailable|service unavailable|bad gateway|gateway time ?out|internal server error|something went wrong|try again later|sign in to|log in to)\b/

/** How sites say a record is not there any more. A site's own wording can be added in the catalog (`goneText`). */
const GONE = /\b(404|page not found|not found|no longer available|no longer exists|has been removed|was removed|been deleted|record (is )?(unavailable|not available)|no records? found|could ?n t find|could not find|does ?n t exist|does not exist)\b/

export type PageState = 'gone' | 'listed' | 'unreadable'

/**
 * What a listing's own page says after an opt-out.
 * - listed: it still names the person.
 * - gone: it was read, it says in the site's words that the record is not there, and it names nobody of that surname.
 * - unreadable: anything else. Nothing is claimed, and the listing stays "submitted, checking".
 */
export function listingPageState(text: string, names: readonly string[], site: { goneText?: readonly string[] } = {}): PageState {
  const page = normalizeText(text)
  const words = new Set(page.split(' '))
  const people = names.map((n) => nameParts(n)).filter((p) => !!p)
  const surnameShown = people.some((p) => p.last.every((part) => words.has(part)) || words.has(p.last.join('')))
  if (surnameShown) return people.some((p) => words.has(p.first) && p.last.every((part) => words.has(part))) ? 'listed' : 'unreadable'
  if (BLOCKED.test(page)) return 'unreadable'
  const siteSays = (site.goneText ?? []).some((t) => normalizeText(t).length > 3 && page.includes(normalizeText(t)))
  return siteSays || GONE.test(page) ? 'gone' : 'unreadable'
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
