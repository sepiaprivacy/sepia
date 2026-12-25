// How the demo account of the store reviewers is recognized: by its ids alone, which nobody else can have (review.ts).
// Kept apart, with no imports of ours, so that every module can ask.

import { randomBytes } from 'node:crypto'

const LOGIN = /^review_[0-9a-f]{32}$/
/** `prf_` ids are random: one that starts with these 64 bits is ours (household.ts `newProfileId`). */
const DEPENDENT = /^prf_de30de30de30de30[0-9a-f]{16}$/
/** No mailbox of a customer has a hyphen in it (onboarding.ts `mailboxHint`, and the older name-based ones). */
const MAILBOX = /^store-demo-[0-9a-f]{8}@/i

export const newReviewLogin = () => `review_${randomBytes(16).toString('hex')}`
export const newReviewDependent = () => `prf_de30de30de30de30${randomBytes(8).toString('hex')}`
export const newReviewMailbox = (domain: string) => `store-demo-${randomBytes(4).toString('hex')}@${domain}`

export const isReviewLogin = (id: string): boolean => LOGIN.test(id)
/** The demo account's own profile, or the made-up child it manages. */
export const isReviewProfile = (id: string): boolean => LOGIN.test(id) || DEPENDENT.test(id)
export const isReviewMailbox = (address: string): boolean => MAILBOX.test((address.match(/<([^<>]+)>\s*$/)?.[1] ?? address).trim())

/** What every refused change answers. */
export const DEMO_REFUSAL = { error: 'demo_account', message: 'This is the demo account. Its people and companies are made up, so nothing is searched or sent for it, and its details stay as they are.' } as const
