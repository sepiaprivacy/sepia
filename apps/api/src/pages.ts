// The pages of people-search sites that show somebody, as every place of the signed-in app speaks of them: what the page shows,
// and where it stands today. One reading of a listing's status for the news, the questions, the reports and the files, so that no
// two of them say different things about the same page.

import type { PageBrief, PageToday, PeopleSearchListing, PeopleSearchReport } from '@sepia/contracts'
import { isHidden, type Customer, type ListingRecord } from '@sepia/db'
import { aboutThem } from './about.ts'
import { mayAct } from './authorization.ts'
import { removalAccess } from './billing.ts'
import { awaitsApproval, buildPeopleSearchReport } from './people-search.ts'
import { getSite } from './sites.ts'
import { join, voiceOf, type Voice } from './voice.ts'
import type { Deps } from './wiring.ts'

export interface Pages {
  profileId: string
  customer: Customer | null
  voice: Voice
  report: PeopleSearchReport
  /** Every listing that may be shown: not ruled out by the person's details, not said to be somebody else's. */
  records: ListingRecord[]
  listings: ReadonlyMap<string, PeopleSearchListing>
  /** A removal that is due really goes out: signed, a plan, not paused, not a test. */
  works: boolean
  removal: boolean
}

export async function loadPages(deps: Deps, profileId: string): Promise<Pages> {
  const [customer, report, stored, access] = await Promise.all([deps.store.getCustomer(profileId), buildPeopleSearchReport(deps, profileId), deps.store.listListings(profileId), removalAccess(deps, profileId)])
  return {
    profileId,
    customer,
    voice: voiceOf(profileId, customer?.legalName),
    report,
    records: stored.filter((l) => l.status !== 'rejected' && !isHidden(l)),
    listings: new Map(report.sites.flatMap((s) => s.listings.map((l) => [l.id, l] as const))),
    works: access.removal && report.mode !== 'dry_run' && customer?.status === 'active' && mayAct(deps, customer) && !awaitsApproval(deps, customer),
    removal: access.removal,
  }
}

/** The page is the person's: they said so, or it was a sure match and they did not say otherwise. */
export const isMine = (l: Pick<ListingRecord, 'verdict' | 'approved'>): boolean => l.approved || l.verdict === 'match'
/** It may be theirs, and only they can say. */
export const isMaybe = (l: Pick<ListingRecord, 'verdict' | 'approved' | 'status'>): boolean => l.status === 'found' && !isMine(l)

export const siteName = (siteId: string): string => getSite(siteId)?.name ?? siteId
const http = (url: string): string => (/^https?:\/\//i.test(url) ? url : '')

export function briefOf(deps: Pick<Deps, 'env'>, p: Pick<Pages, 'listings' | 'voice'>, l: ListingRecord): PageBrief {
  const site = getSite(l.siteId)
  return {
    listingId: l.id,
    siteId: l.siteId,
    site: siteName(l.siteId),
    domain: site?.domains[0] ?? '',
    url: http(l.listingUrl),
    name: l.name,
    age: l.age,
    places: l.locations,
    relatives: l.relatives,
    shows: [...(l.age != null ? (['age'] as const) : []), ...(l.locations.length ? (['place'] as const) : []), ...(l.phones.length ? (['phone'] as const) : []), ...(l.relatives.length ? (['family'] as const) : [])],
    picture: l.screenshotKey ? `${deps.env.publicUrl}/api/people-search/listings/${l.id}/screenshot` : null,
    shownBy: p.listings.get(l.id)?.shownBy ?? null,
    ...judged(p, l),
    firstSeenAt: l.firstSeenAt,
    lastSeenAt: l.lastSeenAt,
  }
}

/** What speaks for it and against it, for somebody who has to say whether it is them. Once that is said, nobody needs it. */
function judged(p: Pick<Pages, 'listings' | 'voice'>, l: ListingRecord): Pick<PageBrief, 'facts' | 'why'> {
  if (l.status !== 'found') return { facts: [], why: [] }
  return { facts: p.listings.get(l.id)?.facts ?? [], why: l.reasons.slice(0, 4).map((r) => aboutThem(r, p.voice.name)) }
}

const NEEDS: Record<string, string> = { birthYear: 'birth year', birthDate: 'date of birth' }

export function todayOf(p: Pages, l: ListingRecord): PageToday {
  const { you, your } = p.voice
  const view = p.listings.get(l.id)
  const at = (standing: PageToday['standing'], when: number | null, said: string): PageToday => ({ standing, at: when, said })
  switch (l.status) {
    case 'rejected':
      return at('maybe', null, `You said this is not ${you}.`)
    case 'found':
      return isMine(l)
        ? at('up', l.lastSeenAt, `It looks like ${you}, and nobody has asked for it yet.${p.works ? ' It waits for your yes.' : ''}`)
        : at('maybe', l.lastSeenAt, `It may be ${you}, or somebody with the same name.`)
    case 'confirmed':
      return p.works ? at('next', l.approvedAt, 'We ask the site next.') : at('up', l.approvedAt, p.report.mode === 'dry_run' ? 'This is test mode, so nothing is sent.' : 'Nobody has asked the site yet.')
    case 'reappeared':
      return at('back', l.returnedAt, join('It was gone and came back.', p.works && 'We ask for it again.'))
    case 'submitted':
    case 'awaiting_email':
    case 'opted_out': {
      const asked = l.submittedAt
      if (view?.gone === 'not_seen') return at('not_seen', view.check?.finishedAt ?? asked, 'We asked the site to take it down. It has not let us look since.')
      if (view?.check?.verdict === 'listed' && view.check.finishedAt > (asked ?? 0)) return at('asked', asked, 'We asked the site to take it down. The page was still up when we last looked.')
      if (l.status === 'opted_out') return at('asked', asked, 'The site confirmed our request. We have not seen yet that the page is gone.')
      if (view?.optOut && view.optOut.outcome !== 'submitted' && (asked == null || view.optOut.at >= asked)) return at('asked', asked ?? view.optOut.at, 'The removal went out, but the site did not say that it arrived.')
      return at('asked', asked, 'We asked the site to take it down.')
    }
    case 'removed':
      if (l.removedAt == null) return at('stuck', null, 'The site no longer runs a people search, so there is nobody to ask and no page to check.')
      return at('gone', l.removedAt, `We opened the page again and it no longer shows ${you}.${view?.gone === 'site' ? ` A new search of the site did not find ${you} either.` : ''}`)
    case 'manual':
      if (l.needs && NEEDS[l.needs]) return at('needs_you', null, `The site does not remove it without ${your} ${NEEDS[l.needs]}.`)
      if (l.needs === 'site') return at('needs_you', null, 'The site wants a person to send its form. It is ready for you.')
      return at('stuck', null, l.needs === 'phone' ? 'The site wants a phone call, which we cannot make yet.' : l.needs === 'account' ? 'The site wants an account, which we cannot create yet.' : l.needs === 'pick' ? `Several records there could be ${you}, and we do not guess.` : 'This step needs a person.')
    case 'failed':
      return at('stuck', null, 'The removal did not go through. It is on our list to fix.')
    case 'id_refused':
      return at('stuck', null, 'The site wanted an ID. We said no, because we never send one.')
  }
}

/** Pages somebody was asked about, or was to be: they have a story of their own. */
export const hasStory = (l: Pick<ListingRecord, 'status' | 'submittedAt' | 'approved'>): boolean => l.submittedAt != null || (l.approved && l.status !== 'found')
export const storyPath = (listingId: string): string => `/removal/${listingId}`
