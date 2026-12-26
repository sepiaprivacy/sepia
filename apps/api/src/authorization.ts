// The authorization a person signs so Sepia may act for them: its text, signing it, and withdrawing it.
//
// The text is produced here, on the server, and the exact words that were on screen are stored with every signature
// (customers.authorization for the one in force, authorization_records for the history), so "what did this person
// authorize, and when" can always be answered. The app shows `authorizationText()` through GET /api/authorization and
// sends back the hash of what it showed; a signature without that hash, or on any other text, is refused.
//
// Counsel must review this text before launch, like packages/core's letters. Bump AUTHORIZATION_VERSION with every
// change to the wording.

import { createHash } from 'node:crypto'
import type { AuthorizationView, SignedAuthorization } from '@sepia/contracts'
import { LAWS, type JurisdictionId } from '@sepia/core'
import type { Authorization, Customer } from '@sepia/db'
import type { Deps } from './wiring.ts'

/** Version of the authorization text; bump when the text changes. */
export const AUTHORIZATION_VERSION = '2026-12-25'

export class AuthorizationError extends Error {
  constructor(
    readonly code: 'authorization_changed' | 'authorization_required' | 'name_mismatch' | 'profile_incomplete' | 'guardian_incomplete' | 'not_needed' | 'stopped_by_person',
    message: string,
    readonly status: 400 | 409 = 409,
  ) {
    super(message)
  }
}

export const normName = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
/**
 * The date as written in the text. UTC, so the server and every reader agree on the day, and it says so: in the evening in
 * the United States it is already tomorrow's date. Whether the signer's own day should stand here is a question for counsel.
 */
const longDate = (ms: number) => `${new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })} (UTC)`

export interface AuthorizationSubject {
  legalName: string
  jurisdiction: JurisdictionId | null
  /** Set when someone signs for this person: their own legal name and how they relate. */
  guardian?: { name: string; relationship: 'child' | 'managed_adult' | null } | null
}

/** The one-page authorization, as shown and as stored. */
export function authorizationText(s: AuthorizationSubject, now: number): string {
  const law = LAWS[s.jurisdiction ?? 'us-other']
  const person = s.legalName
  const g = s.guardian
  // Where no law gives a right to delete, Sepia asks on the person's behalf; it does not claim a legal status.
  const role = law.binding ? `as ${g ? `${person}'s` : 'my'} authorized agent under the ${law.name} and other privacy laws that apply` : `on ${g ? `${person}'s` : 'my'} behalf`
  const purpose = `for the purpose of asking businesses that collect, sell or share personal information (data brokers and people-search sites) to delete ${g ? `${person}'s` : 'my'} personal information and to stop selling or sharing it`
  const standing = g ? (g.relationship === 'managed_adult' ? `am authorized by ${person} to act for them` : `am the parent or legal guardian of ${person}`) : ''
  const opening = g ? `I, ${g.name}, ${standing}, and on ${person}'s behalf I authorize Sepia Privacy to act ${role}, ${purpose}.` : `I, ${person}, authorize Sepia Privacy to act ${role}, ${purpose}.`
  const whose = g ? `${person}'s` : 'my'
  const whom = g ? person : 'me'
  return [
    'AUTHORIZATION',
    '',
    opening,
    '',
    `Sepia Privacy may, in ${whose} name:`,
    `1. Send deletion and opt-out requests and follow-ups, using fixed letter templates, from a private mailbox it hosts for ${whom}.`,
    '2. Receive and read replies sent to that mailbox, and answer them.',
    '3. Fill in businesses’ request and opt-out forms with the details I have given it.',
    '4. Confirm requests through verification links the business sends to that mailbox, when the link is on the business’s own website.',
    '5. Prepare the record of a request that was refused or ignored, so that I can file a complaint with a regulator myself. Sepia Privacy does not file complaints.',
    '',
    'Sepia Privacy will not:',
    `• Send or upload any identity document, or ask ${g ? 'for one' : 'me for one'}.`,
    `• Use details I have not given it, or use or share ${whose} details for anything else.`,
    '',
    `I can see everything that is done in the app, pause it at any time, and withdraw this authorization in Settings. Withdrawing it stops all new work in ${whose} name.`,
    '',
    g ? `Signed electronically by ${g.name}, on behalf of ${person}, on ${longDate(now)}.` : `Signed electronically by ${person} on ${longDate(now)}.`,
  ].join('\n')
}

/** Who signs for a profile and what they sign, from what is stored. `legalName` overrides the saved name (a name change). */
export async function authorizationFor(deps: Deps, userId: string, profileId: string, opts: { legalName?: string; now?: number } = {}): Promise<{ customer: Customer; signerName: string | null; subject: AuthorizationSubject | null; text: string; textHash: string }> {
  const customer = await deps.store.ensureCustomer(profileId)
  const legalName = (opts.legalName ?? customer.legalName ?? '').trim().replace(/\s+/g, ' ')
  let signerName: string | null = legalName || null
  let guardian: AuthorizationSubject['guardian'] = null
  if (profileId !== userId) {
    const [g, membership] = await Promise.all([deps.store.getCustomer(userId), deps.store.membershipOf(profileId)])
    signerName = g?.legalName ?? null
    guardian = { name: signerName ?? '[your full legal name]', relationship: membership?.relationship ?? null }
  }
  const subject = legalName ? { legalName, jurisdiction: customer.jurisdiction, guardian } : null
  const text = authorizationText(subject ?? { legalName: '[full legal name]', jurisdiction: customer.jurisdiction, guardian }, opts.now ?? Date.now())
  return { customer, signerName, subject, text, textHash: sha256(text) }
}

const toSigned = (a: Authorization): SignedAuthorization => ({ signedAt: a.signedAt, signedName: a.signedName, version: a.version, text: a.text ?? null, onBehalfOf: a.onBehalfOf ?? null, relationship: a.relationship ?? null })

export async function authorizationView(deps: Deps, userId: string, profileId: string, opts: { legalName?: string } = {}): Promise<AuthorizationView> {
  const a = await authorizationFor(deps, userId, profileId, opts)
  const history = await deps.store.listAuthorizationRecords(profileId)
  return {
    required: deps.env.mode !== 'self',
    version: AUTHORIZATION_VERSION,
    text: a.text,
    textHash: a.textHash,
    signerName: a.signerName,
    current: a.customer.authorization ? toSigned(a.customer.authorization) : null,
    revokedAt: a.customer.authorizationRevokedAt,
    history: history.map((h) => ({ kind: h.kind, at: h.at, version: h.version })),
  }
}

/**
 * Sign the authorization for a profile. An adult signs their own with their own legal name; for a dependent the
 * guardian signs with theirs. With `legalName` the signature is for that new name (profile.ts changes the name in the
 * same step). The authorization it replaces is kept in the history as superseded.
 */
export async function signAuthorization(
  deps: Deps,
  p: { userId: string; profileId: string; signedName: string; textHash?: string | undefined; legalName?: string; ip: string | null; userAgent: string | null },
): Promise<Authorization> {
  const { store } = deps
  if (deps.env.mode === 'self') throw new AuthorizationError('not_needed', 'No authorization is needed when you run Sepia yourself')
  const now = Date.now()
  const a = await authorizationFor(deps, p.userId, p.profileId, { ...(p.legalName ? { legalName: p.legalName } : {}), now })
  if (!a.subject) throw new AuthorizationError('profile_incomplete', 'Finish the "profile" step first')
  // The person the profile is about said stop. Nobody signs for them again until they allow it themselves.
  if (a.customer.stoppedByPersonAt != null) throw new AuthorizationError('stopped_by_person', STOPPED_BY_PERSON.message)
  const dependent = p.profileId !== p.userId
  if (!a.signerName) throw new AuthorizationError('guardian_incomplete', 'Add your own legal name (your "profile" step) first: you sign as their guardian')
  if (normName(p.signedName) !== normName(a.signerName)) {
    throw new AuthorizationError('name_mismatch', dependent ? 'Sign with your own legal name: you sign on their behalf' : 'Sign with your legal name as it appears on your profile', 400)
  }
  // What is stored must be what was shown: a signature that names no text, or other text, is refused. The text
  // carries the day it is signed, so a page left open overnight is refused too.
  if (!p.textHash || p.textHash !== a.textHash) throw new AuthorizationError('authorization_changed', 'The authorization text has changed since it was shown. Read it again, then sign.')

  const base = { signedName: p.signedName.trim(), signedAt: now, ip: p.ip, userAgent: p.userAgent, version: AUTHORIZATION_VERSION, text: a.text, textHash: a.textHash }
  const authorization: Authorization = dependent
    ? { ...base, onBehalfOf: a.subject.legalName, signedByUserId: p.userId, ...(a.subject.guardian?.relationship ? { relationship: a.subject.guardian.relationship } : {}) }
    : base
  const previous = a.customer.authorization
  if (previous) await store.addAuthorizationRecord(p.profileId, { kind: 'superseded', version: previous.version, textHash: previous.textHash ?? null })
  // Withdrawing paused the agent; signing again is the person asking for the work to restart.
  const restart = a.customer.authorizationRevokedAt != null && a.customer.status === 'paused'
  await store.updateCustomer(p.profileId, {
    authorization,
    authorizationRevokedAt: null,
    ...(p.legalName ? { legalName: a.subject.legalName } : {}),
    ...(restart ? { status: a.customer.firstLettersApprovedAt ? ('active' as const) : ('onboarding' as const) } : {}),
  })
  await store.addAuthorizationRecord(p.profileId, {
    kind: 'signed',
    version: AUTHORIZATION_VERSION,
    text: a.text,
    textHash: a.textHash,
    signedName: base.signedName,
    onBehalfOf: authorization.onBehalfOf ?? null,
    signedByUserId: authorization.signedByUserId ?? null,
    relationship: authorization.relationship ?? null,
    ip: p.ip,
    userAgent: p.userAgent,
  })
  await store.addEvent(p.profileId, {
    actor: 'user',
    kind: 'authorized',
    ref: null,
    summary: dependent ? `Signed by a guardian on this person's behalf (version ${AUTHORIZATION_VERSION}).` : `You signed the authorization (version ${AUTHORIZATION_VERSION}).`,
    ...(dependent ? { data: { signedByUserId: p.userId } } : {}),
  })
  if (restart && a.customer.firstLettersApprovedAt) await deps.jobs.enqueueTurn(p.profileId, { type: 'user', note: 'resumed' })
  return authorization
}

/**
 * Withdraw the authorization: nothing more is sent or submitted in the person's name until a new one is signed.
 * The agent is paused, queued and scheduled work is deleted, and the withdrawal is recorded. What was already sent
 * stays on record. Returns false when there was nothing to withdraw.
 */
export async function revokeAuthorization(deps: Deps, userId: string, profileId: string): Promise<boolean> {
  const { store } = deps
  const customer = await store.ensureCustomer(profileId)
  if (!customer.authorization) return false
  await store.addAuthorizationRecord(profileId, { kind: 'revoked', version: customer.authorization.version, textHash: customer.authorization.textHash ?? null, ...(profileId !== userId ? { signedByUserId: userId } : {}) })
  await store.updateCustomer(profileId, { authorization: null, authorizationRevokedAt: Date.now(), status: 'paused' })
  const { deleted } = await deps.jobs.forget(profileId)
  await store.addEvent(profileId, {
    actor: 'user',
    kind: 'authorization_revoked',
    ref: null,
    summary: profileId === userId ? 'You withdrew your authorization. Nothing more is sent or submitted in your name.' : 'The authorization was withdrawn by the person who manages this profile. Nothing more is sent or submitted.',
    data: { jobsCancelled: deleted },
  })
  deps.log.info('authorization revoked', { jobsCancelled: deleted })
  return true
}

/** What every route that would start work answers while a managed adult's own stop stands. */
export const STOPPED_BY_PERSON = { error: 'stopped_by_person', message: 'The person this profile is about asked Sepia to stop everything done in their name. Only they can allow it again, from their own private link.' } as const

/**
 * A managed adult pressed "Stop everything" on their own page. It is the one voice they have, so it is more than a
 * pause: the authorization signed for them is withdrawn and recorded as withdrawn, queued work is deleted, and the
 * stop is kept on the profile. While it stands, no one can sign for them or resume the agent (the person who manages
 * them included). Only the person lifts it (`allowAgainByPerson`), or the operator. Returns false when it already stood.
 */
export async function stopByPerson(deps: Deps, profileId: string, now = Date.now()): Promise<boolean> {
  const { store } = deps
  const customer = await store.getCustomer(profileId)
  if (!customer || customer.stoppedByPersonAt != null) return false
  const a = customer.authorization
  if (a) await store.addAuthorizationRecord(profileId, { kind: 'revoked', version: a.version, textHash: a.textHash ?? null })
  await store.updateCustomer(profileId, { authorization: null, authorizationRevokedAt: now, status: 'paused', stoppedByPersonAt: now })
  const { deleted } = await deps.jobs.forget(profileId)
  await store.addEvent(profileId, { actor: 'user', kind: 'stopped_by_person', ref: null, summary: 'The person this profile is about asked for everything to stop. The authorization signed for them is withdrawn. Only they can allow Sepia to work for them again.', data: { jobsCancelled: deleted } })
  return true
}

/**
 * The person lifts their own stop (their page), or the operator does (`ops clear-stop`). Nothing starts by this: the
 * authorization stays withdrawn and the agent paused until someone signs for them again.
 */
export async function allowAgainByPerson(deps: Pick<Deps, 'store'>, profileId: string, by: 'person' | 'operator'): Promise<boolean> {
  const customer = await deps.store.getCustomer(profileId)
  if (!customer || customer.stoppedByPersonAt == null) return false
  await deps.store.updateCustomer(profileId, { stoppedByPersonAt: null })
  await deps.store.addEvent(profileId, { actor: by === 'person' ? 'user' : 'system', kind: 'stop_lifted', ref: null, summary: by === 'person' ? 'The person this profile is about allowed Sepia to work for them again. Nothing is sent until the authorization is signed again.' : 'The operator lifted the stop on this profile at the person\'s request. Nothing is sent until the authorization is signed again.' })
  return true
}

/** May Sepia start work in this person's name? Self mode needs no authorization. Never while the person's own stop stands. */
export function mayAct(deps: Pick<Deps, 'env'>, customer: (Pick<Customer, 'authorization'> & Partial<Pick<Customer, 'stoppedByPersonAt'>>) | null): boolean {
  return !!customer && customer.stoppedByPersonAt == null && (deps.env.mode === 'self' || !!customer.authorization)
}

/** True while an authorization that was signed is withdrawn and no new one is in force (hosted and dev). */
export function withdrawn(deps: Pick<Deps, 'env'>, customer: Pick<Customer, 'authorization' | 'authorizationRevokedAt'> | null): boolean {
  return deps.env.mode !== 'self' && !!customer && customer.authorizationRevokedAt != null && !customer.authorization
}

/** What every route answers (409) when it would start work while the authorization is withdrawn. */
export const WITHDRAWN = { error: 'authorization_required', message: 'The authorization was withdrawn, so nothing is sent or searched. Sign a new one in Settings to start again.' } as const

/** Why nothing may be started for this profile now, as the API answers it (409): the person's own stop, or a withdrawal. Null when it may. */
export function startRefusal(deps: Pick<Deps, 'env'>, customer: Pick<Customer, 'authorization' | 'authorizationRevokedAt' | 'stoppedByPersonAt'> | null): typeof STOPPED_BY_PERSON | typeof WITHDRAWN | null {
  if (customer?.stoppedByPersonAt != null) return STOPPED_BY_PERSON
  return withdrawn(deps, customer) ? WITHDRAWN : null
}
