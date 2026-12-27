// The people-search catalog as the API looks a site up: the real one, and for the demo account of the store reviewers
// its made-up sites (review-fixtures.ts). Lists and counts are made from the real catalog alone.

import { getSite as catalogSite, peopleSearchSites, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import { isReviewProfile } from './review-ids.ts'
import { REVIEW_SITES } from './review-fixtures.ts'

const made = new Map(REVIEW_SITES.map((s) => [s.id, s]))

export const getSite = (id: string): PeopleSearchSite | undefined => catalogSite(id) ?? made.get(id)
/** The sites a profile's report is about. */
export const sitesOf = (profileId: string): readonly PeopleSearchSite[] => (isReviewProfile(profileId) ? REVIEW_SITES : peopleSearchSites)
