// The made-up companies and people-search sites of the store reviewers' demo account (review.ts). None of them exists:
// every address is under `.example`, which the internet never delivers to (RFC 2606). Only the demo account's rows name
// them. They are not in the registry (packages/broker-data) and in no count: test/review.test.ts checks both.

import type { BrokerRecord } from '@sepia/broker-data'
import type { PeopleSearchSite } from '@sepia/broker-data/people-search'

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-')

const COMPANIES = [
  'Northwind Data', 'Harborlight Records', 'Tallgrass Audiences', 'Cedar and Finch Lists', 'Lanternfish Data', 'Quarry Lane Marketing', 'Saltmarsh People Index', 'Copperline Leads',
  'Mossgate Analytics', 'Driftwood Profiles', 'Ninefold Consumer Data', 'Pinecrest Household Files', 'Marrowstone Insight', 'Oldmill Mailing Lists', 'Fernhollow Data', 'Greywater Segments',
  'Thistledown Records', 'Kestrel Row Data', 'Lowtide Identity', 'Buckthorn Audience Works', 'Slateford Lookup Data', 'Wickerby Lists', 'Elderbrook Data Services', 'Juniper Fold Media',
  'Rookery Consumer Files', 'Sandbar Lead Exchange', 'Hollowell Data Partners', 'Amberjack Profiles', 'Stonewether Records', 'Peregrine Mill Data', 'Dovecote Marketing Files', 'Larkspur Data Exchange',
] as const

export const REVIEW_BROKERS: readonly BrokerRecord[] = COMPANIES.map((name) => ({
  id: `demo-${slug(name)}`,
  name,
  website: `https://${slug(name)}.example`,
  email: `privacy@${slug(name)}.example`,
  domains: [`${slug(name)}.example`],
  sources: ['demo'],
  stats: null as unknown as BrokerRecord['stats'],
}))

const SITES = ['Findalong', 'Whoverse Lookup', 'Neighborly Index', 'Publicfile Finder', 'Peoplewell', 'Address Almanac', 'Oldnumber', 'Kinfolk Search', 'Statebook Records', 'Rolodeck'] as const

export const REVIEW_SITES: readonly PeopleSearchSite[] = SITES.map((name) => ({
  id: `demo-${slug(name)}`,
  name,
  domains: [`${slug(name)}.example`],
  active: true,
  searchUrl: `https://${slug(name)}.example/search`,
  plainSearch: true,
  searchInputs: ['name', 'city', 'state'],
  optOutUrl: `https://${slug(name)}.example/opt-out`,
  needsListingUrl: true,
  confirmation: 'none',
  needsAccount: false,
  parent: null,
  notes: 'Made up.',
  checkedAt: null,
  source: 'unverified',
  sources: [],
}))
