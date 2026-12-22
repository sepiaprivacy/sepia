// Whose name may be searched and removed. Sepia never asks for an ID document, so these rules do the tying instead:
//
// - A profile is one person. Once its authorization is signed its legal name is locked: a change needs a new
//   signature on the text that names the new name (profile.ts, authorization.ts), puts what was found under the old
//   name back to "not confirmed", searches again, and is allowed only a few times (NAME_CHANGES_PER_90_DAYS).
// - An account acts for its own holder, and for dependents an adult vouched for. The statement they agreed to is kept
//   exactly as it was shown, and nothing runs for a dependent without one.
// - One account may have only a few different names searched in a year, so it cannot be used to look people up.
//
// Self-hosted (MODE=self) is one person on their own machine with their own mailbox: none of this applies there.

import { getConnInfo } from '@hono/node-server/conninfo'
import type { AttestationRecord } from '@sepia/db'
import type { Context, Hono } from 'hono'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
const NAMES_WINDOW_MS = 365 * DAY

/** PEOPLE_SEARCH_NAMES_PER_YEAR: different names one account may have searched in a year (default 6: a household of four, and two corrections). */
export function namesPerYear(env: NodeJS.ProcessEnv): number {
  const n = Number(env.PEOPLE_SEARCH_NAMES_PER_YEAR)
  return env.PEOPLE_SEARCH_NAMES_PER_YEAR?.trim() && Number.isInteger(n) && n >= 1 && n <= 50 ? n : 6
}

const norm = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
export const sameName = (a: string, b: string) => norm(a) === norm(b)
/** A dependent has no login of its own; its profile id says so (packages/db `newProfileId`). */
const isDependent = (profileId: string) => profileId.startsWith('prf_')

export const ATTESTATION_VERSION = '2026-12-22'
/** What is stored when a client did not send the words it showed. */
export const ATTESTATION_TEXT: Record<AttestationRecord['relationship'], string> = {
  child: 'I am this child\'s parent or legal guardian, and I have the legal right to ask companies to delete their personal information on their behalf. I understand Sepia will act in their name based on this statement, and that making it falsely may be unlawful.',
  managed_adult: 'I am legally authorized to act for this adult (for example under a power of attorney or guardianship). I understand Sepia will act in their name based on this statement, and that making it falsely may be unlawful.',
}

export function clientIp(c: Context): string | null {
  const xff = c.req.header('x-forwarded-for')
  if (xff) return xff.split(',')[0]!.trim() || null
  try {
    return getConnInfo(c).remote.address ?? null
  } catch {
    return null
  }
}

/** Records the statement an adult agreed to when adding a dependent: the words as shown, who, when, from where. */
export async function recordAttestation(deps: Deps, a: { profileId: string; byUserId: string; relationship: AttestationRecord['relationship']; shown?: string | undefined; ip: string | null }): Promise<AttestationRecord> {
  const shown = a.shown?.trim()
  const record: AttestationRecord = { profileId: a.profileId, byUserId: a.byUserId, relationship: a.relationship, version: ATTESTATION_VERSION, text: shown || ATTESTATION_TEXT[a.relationship], ip: a.ip, at: Date.now() }
  await deps.store.saveAttestation(record)
  return record
}

export interface Refusal {
  status: 403 | 409 | 429
  error: 'attestation_required' | 'name_limit' | 'profile_incomplete' | 'authorization_required'
  message: string
}

/**
 * May this profile be searched, and on whose account does it count? A dependent needs the statement of the adult who
 * added them. A name new to the account counts against the account's yearly limit; reaching it is logged for the operator.
 */
export async function allowSearch(deps: Deps, profileId: string): Promise<{ ok: true } | ({ ok: false } & Refusal)> {
  const c = await deps.store.getCustomer(profileId)
  if (!c?.legalName) return { ok: false, status: 409, error: 'profile_incomplete', message: 'Add your legal name (and city and state) first.' }
  if (deps.env.mode === 'self') return { ok: true }
  let accountId = profileId
  if (isDependent(profileId)) {
    const attested = await deps.store.getAttestation(profileId)
    if (!attested) return { ok: false, status: 403, error: 'attestation_required', message: 'Confirm that you may act for this person before Sepia searches for them.' }
    accountId = attested.byUserId
  }
  const limit = namesPerYear(deps.env.raw)
  const seen = await deps.store.searchedNames(accountId, Date.now() - NAMES_WINDOW_MS, c.legalName)
  if (!seen.known && seen.count >= limit) {
    deps.log.warn('people-search name limit reached', { accountId, profileId, names: seen.count, limit })
    return { ok: false, status: 429, error: 'name_limit', message: `This account has already had ${seen.count} different names searched this year. Sepia is for you and your household, not for looking people up. Write to us if this is a mistake.` }
  }
  await deps.store.recordSearchedName(accountId, c.legalName)
  return { ok: true }
}

/**
 * May Sepia submit removals in this profile's name? Only with a signed authorization that names the profile as it is
 * now: the person's own signature, or for a dependent the signature of the adult who vouched for them.
 */
export async function allowRemoval(deps: Deps, profileId: string): Promise<{ ok: true } | ({ ok: false } & Refusal)> {
  if (deps.env.mode === 'self') return { ok: true }
  const c = await deps.store.getCustomer(profileId)
  const a = c?.authorization
  const signedFor = a?.onBehalfOf ?? a?.signedName
  if (!c?.legalName || !a || !signedFor || !sameName(signedFor, c.legalName)) return { ok: false, status: 403, error: 'authorization_required', message: 'Sign the authorization first: Sepia removes listings only for the person who signed for them.' }
  if (isDependent(profileId) && !(await deps.store.getAttestation(profileId))) return { ok: false, status: 403, error: 'attestation_required', message: 'Confirm that you may act for this person before Sepia removes anything for them.' }
  return { ok: true }
}

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

export function identityRoutes(app: Hono<Vars>, deps: Deps, input: Input) {
  const { store } = deps

  /** The statements an adult agrees to when adding a dependent, for a client that shows the server's wording. */
  app.get('/api/household/attestation', (c) => c.json({ version: ATTESTATION_VERSION, text: ATTESTATION_TEXT }))

  /** The statement on file for the dependent this request acts on. */
  app.get('/api/profile/attestation', async (c) => {
    const a = await store.getAttestation(c.get('profileId'))
    return a ? c.json({ relationship: a.relationship, version: a.version, text: a.text, at: a.at }) : c.json({ error: 'not_found' }, 404)
  })
}
