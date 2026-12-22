// Whose name may be searched and removed. Sepia never asks for an ID document, so these rules do the tying instead:
//
// - A profile is one person. Once it has been searched or its authorization signed, its legal name is locked: a
//   change needs a new signature, wipes what was found under the old name, and is allowed once in 90 days.
// - An account acts for its own holder, and for dependents an adult vouched for. The statement they agreed to is kept
//   exactly as it was shown, and nothing runs for a dependent without one.
// - One account may have only a few different names searched in a year, so it cannot be used to look people up.
//
// Self-hosted (MODE=self) is one person on their own machine with their own mailbox: none of this applies there.

import { getConnInfo } from '@hono/node-server/conninfo'
import { ChangeLegalNameInput } from '@sepia/contracts'
import { CLOSED } from '@sepia/core'
import type { AttestationRecord, Authorization, Customer } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { AUTHORIZATION_VERSION } from './onboarding.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
export const NAME_CHANGE_INTERVAL_MS = 90 * DAY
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

/** Is the legal name locked? Yes once the authorization is signed or a scan was run under it. */
export async function nameLocked(deps: Deps, c: Pick<Customer, 'userId' | 'authorization' | 'legalName'>): Promise<boolean> {
  if (deps.env.mode === 'self' || !c.legalName) return false
  return !!c.authorization || (await deps.store.hasScan(c.userId))
}

export interface Refusal {
  status: 403 | 409 | 429
  error: 'name_locked' | 'name_change_limit' | 'attestation_required' | 'name_limit' | 'profile_incomplete' | 'authorization_required'
  message: string
}

/** For the profile form: null when this save may go through (the name is unchanged, or not locked yet). */
export async function refuseNameEdit(deps: Deps, profileId: string, legalName: string): Promise<Refusal | null> {
  const c = await deps.store.getCustomer(profileId)
  if (!c?.legalName || sameName(c.legalName, legalName) || !(await nameLocked(deps, c))) return null
  return { status: 409, error: 'name_locked', message: 'Your legal name is locked because your authorization and your results are tied to it. To change it, sign a new authorization with the new name.' }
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

  /**
   * Change a locked legal name. The request is the new signature: the old authorization is replaced, everything found
   * under the old name is deleted, and the next change has to wait 90 days.
   */
  app.post('/api/profile/legal-name', async (c) => {
    const userId = c.get('userId')
    const profileId = c.get('profileId')
    const { legalName, signedName } = await input(c, ChangeLegalNameInput)
    const customer = await store.getCustomer(profileId)
    if (!customer?.legalName) return c.json({ error: 'profile_incomplete', message: 'Add your legal name first.' }, 409)
    const next = legalName.trim().replace(/\s+/g, ' ')
    if (sameName(next, customer.legalName)) return c.json({ ok: true, changed: false })
    const last = await store.getNameChangedAt(profileId)
    if (deps.env.mode !== 'self' && last && Date.now() - last < NAME_CHANGE_INTERVAL_MS) {
      deps.log.warn('legal name change refused: too soon', { profileId })
      return c.json({ error: 'name_change_limit', message: 'A legal name can be changed once in 90 days. Write to us if you need it sooner.', retryAt: last + NAME_CHANGE_INTERVAL_MS }, 429)
    }
    let authorization: Authorization | null = null
    if (deps.env.mode !== 'self') {
      const base = { signedName: signedName.trim(), signedAt: Date.now(), ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null, version: AUTHORIZATION_VERSION }
      if (profileId === userId) {
        if (!sameName(signedName, next)) return c.json({ error: 'invalid_input', message: 'Sign with the new legal name exactly as you typed it.' }, 400)
        authorization = base
      } else {
        const guardian = await store.getCustomer(userId)
        if (!guardian?.legalName || !sameName(signedName, guardian.legalName)) return c.json({ error: 'invalid_input', message: 'Sign with your own legal name: you sign on their behalf.' }, 400)
        const relationship = (await store.membershipOf(profileId))?.relationship
        authorization = { ...base, onBehalfOf: next, signedByUserId: userId, ...(relationship ? { relationship } : {}) }
      }
    }
    // Self-hosted there is no signature to replace: an authorization that is on file is left as it is, never wiped.
    const wasSigned = deps.env.mode !== 'self' && !!customer.authorization
    await store.updateCustomer(profileId, { legalName: next, ...(wasSigned ? { authorization } : {}) })
    // Listings, screenshots and opt-outs found under the old name are another name's now.
    await store.clearFindings(profileId)
    await store.setNameChangedAt(profileId, Date.now())
    // Letters already with a broker named the old name. They are not withdrawn or rewritten here: they stay open, and
    // whatever is sent from now on carries the new name. The person is told so, not left to find out.
    const openRequests = (await store.listRequests(profileId)).filter((r) => r.state !== 'draft' && !CLOSED.has(r.state)).length
    const letters = openRequests ? ` ${openRequests} request${openRequests === 1 ? '' : 's'} already sent to brokers under the old name stay${openRequests === 1 ? 's' : ''} open. Letters sent from now on carry the new name.` : ''
    await store.addEvent(profileId, { actor: 'user', kind: 'legal_name_changed', ref: null, summary: `The legal name on this profile was changed${wasSigned ? ' and the authorization signed again' : ''}. Results found under the old name were deleted.${letters}`, data: { byUserId: userId, resigned: wasSigned, openRequests } })
    deps.log.warn('legal name changed after lock', { profileId, byUserId: userId, openRequests })
    return c.json({ ok: true, changed: true, openRequests, ...(letters ? { message: letters.trim() } : {}) })
  })
}
