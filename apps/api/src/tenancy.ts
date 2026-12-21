// Tenancy: who may act on which profile, decided here and nowhere else (contracts "Accounts, households and profiles").
//
// - Every signed-in request acts on exactly one *profile* (the data subject). `profileScope` resolves it from the
//   session user and the optional X-Sepia-Profile header and puts it in the context as `profileId`. Customer routes
//   read `c.get('profileId')` and nothing else; the store filters every query by that id.
// - Your own profile id is your user id. Any other profile is allowed only when it is an active *dependent* in a
//   household where you are an active owner or admin (`store.canManageDependent`, one SQL query). Other adults are
//   never resolvable, whatever the header says: their data is reachable only as totals through GET /api/household.
// - A header the caller may not use gets 403 `profile_forbidden`, the same for malformed, unknown and other people's
//   ids, so the response says nothing about whether a profile exists.
// - Household management rules (invite, remove, leave) are the pure functions at the bottom.

import { PROFILE_HEADER } from '@sepia/contracts'
import type { AppStore, MemberRecord, Plan, Role } from '@sepia/db'
import type { MiddlewareHandler } from 'hono'
import type { Env } from './env.ts'

export type Vars = {
  Variables: {
    reqId: string
    /** The signed-in login (self mode: the implicit local user). Only household routes use it directly. */
    userId: string
    /** The profile this request acts on. Every customer route uses this, never a client-supplied id. */
    profileId: string
  }
}

export type Resolved = { ok: true; profileId: string } | { ok: false; status: 403; error: 'profile_forbidden' }

const DEPENDENT_ID = /^prf_[0-9a-f]{32}$/

export async function resolveProfile(store: Pick<AppStore, 'canManageDependent'>, userId: string, header: string | undefined): Promise<Resolved> {
  const wanted = header?.trim()
  if (!wanted || wanted === userId) return { ok: true, profileId: userId }
  if (DEPENDENT_ID.test(wanted) && (await store.canManageDependent(userId, wanted))) return { ok: true, profileId: wanted }
  return { ok: false, status: 403, error: 'profile_forbidden' }
}

/** Runs after authentication on every /api/* route that needs a session. */
export function profileScope(store: AppStore): MiddlewareHandler<Vars> {
  return async (c, next) => {
    const r = await resolveProfile(store, c.get('userId'), c.req.header(PROFILE_HEADER))
    if (!r.ok) return c.json({ error: r.error, message: 'You may not act on that profile.' }, r.status)
    c.set('profileId', r.profileId)
    return next()
  }
}

// ───────────── households: plans and permissions ─────────────

/** Billing seam: until payments exist, a new household is Family (4 seats) under FAMILY_BETA, otherwise one seat. */
export function planForNewHousehold(env: Pick<Env, 'familyBeta'>): { plan: Plan; seats: number } {
  return env.familyBeta ? { plan: 'family', seats: 4 } : { plan: 'sepia', seats: 1 }
}

export const INVITE_TTL_MS = 7 * 86_400_000
export const INVITES_PER_DAY = 10

const administers = (role: Role) => role === 'owner' || role === 'admin'

export function canAddPeople(actor: MemberRecord): boolean {
  return actor.status === 'active' && administers(actor.role)
}

/** Owners may invite admins or members; admins only members. */
export function canInviteAs(actor: MemberRecord, role: Role): boolean {
  if (!canAddPeople(actor) || role === 'owner') return false
  return actor.role === 'owner' || role === 'member'
}

/** Removing someone else (yourself goes through leave). Nobody removes the owner; admins remove only members. */
export function canRemove(actor: MemberRecord, target: MemberRecord): boolean {
  if (target.householdId !== actor.householdId || target.profileId === actor.profileId) return false
  if (!canAddPeople(actor) || target.role === 'owner') return false
  return actor.role === 'owner' || target.role === 'member'
}

/** What the caller sees about one member in GET /api/household. */
export function visibility(actor: MemberRecord, target: MemberRecord): { isMe: boolean; canManage: boolean; progress: boolean; inviteEmail: boolean } {
  const isMe = target.profileId === actor.profileId
  const admin = actor.status === 'active' && administers(actor.role)
  const canManage = isMe || (admin && target.kind === 'dependent' && target.status === 'active')
  return { isMe, canManage, progress: target.status === 'active' && (isMe || admin), inviteEmail: admin && target.status === 'invited' }
}
