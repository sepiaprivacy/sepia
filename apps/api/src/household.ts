// HOUSEHOLD_ROUTES (contracts). Every route acts as the signed-in login's *own* profile (userId); the X-Sepia-Profile
// header does not change who is managing the household. Permissions come from tenancy.ts.
//
// Removal policy:
// - An adult who leaves or is removed keeps their own profile and all its data; only the membership row goes.
// - A removed dependent is detached, not deleted: their agent is paused, their row keeps removed_at, and their data
//   (requests, letters, replies) stays until someone explicitly deletes it. Nobody can open the profile afterwards.
// - `?purge=1` with { confirm: 'DELETE' } permanently deletes a dependent (active or already removed) instead:
//   account.ts deleteProfileEverywhere, the same routine as account deletion.
// - The owner cannot leave while anyone else (member, invite or dependent) is in the household; when they are alone,
//   leaving deletes the household. There is no ownership transfer route yet.

import { createHash, randomBytes } from 'node:crypto'
import { AcceptInviteInput, CreateHouseholdInput, DependentInput, InviteInput, PurgeProfileInput, type Household, type HouseholdMember } from '@sepia/contracts'
import { HouseholdError, newProfileId, type MemberRecord } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { deleteProfileEverywhere } from './account.ts'
import { counted, householdPlanFor } from './billing.ts'
import { clientIp, recordAttestation } from './identity.ts'
import { canAddPeople, canInviteAs, canRemove, INVITE_TTL_MS, INVITES_PER_DAY, visibility, type Vars } from './tenancy.ts'
import { onboardingStep, toRow, totalsFor } from './views.ts'
import type { Deps } from './wiring.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

export const hashInviteToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')

const ERRORS: Record<string, { status: 400 | 403 | 404 | 409 | 410 | 429; message: string }> = {
  not_available_in_self_mode: { status: 404, message: 'Households are not available when you run Sepia yourself.' },
  no_household: { status: 404, message: 'You are not in a household.' },
  already_in_household: { status: 409, message: 'You are already in a household. Leave it first.' },
  seats_full: { status: 409, message: 'Every seat in this household is taken.' },
  seat_year_limit: { status: 409, message: 'A household covers its seats plus one replacement in any 12 months, and this one has reached that. A place opens a year after someone left.' },
  seat_month_limit: { status: 409, message: 'Too many people were added to this household in the last 30 days. You can add someone again when 30 days have passed since the first of them was added.' },
  forbidden: { status: 403, message: 'Only the household owner or an admin can do that.' },
  not_found: { status: 404, message: 'No such member in your household.' },
  already_invited: { status: 409, message: 'That address already has a pending invite.' },
  rate_limited: { status: 429, message: `At most ${INVITES_PER_DAY} invites a day.` },
  invalid_invite: { status: 404, message: 'This invite link is not valid. Ask for a new one.' },
  invite_expired: { status: 410, message: 'This invite has expired. Ask for a new one.' },
  use_account_deletion: { status: 400, message: 'To delete your own data, delete your account (DELETE /api/account).' },
  not_a_dependent: { status: 409, message: 'Only a dependent can be deleted this way. Adults delete their own accounts.' },
  owner_cannot_leave: { status: 409, message: 'Remove everyone else first: the owner cannot leave a household with other people in it.' },
}

class Refused extends Error {}
const refuse = (code: keyof typeof ERRORS) => {
  throw Object.assign(new Refused(code), { code })
}

export function householdErrorResponse(c: Context, err: unknown): Response | null {
  const code = err instanceof Refused ? err.message : err instanceof HouseholdError ? err.code : null
  if (!code || !ERRORS[code]) return null
  const e = ERRORS[code]!
  return c.json({ error: code, message: e.message }, e.status)
}

export async function buildHousehold(deps: Deps, userId: string): Promise<Household | null> {
  const me = await deps.store.membershipOf(userId)
  if (!me || me.status !== 'active') return null
  const household = await deps.store.getHousehold(me.householdId)
  if (!household) return null
  const now = Date.now()
  const members = await deps.store.listMembers(household.id)
  const out: HouseholdMember[] = await Promise.all(
    members.map(async (m): Promise<HouseholdMember> => {
      const v = visibility(me, m)
      const customer = m.status === 'active' ? await deps.store.getCustomer(m.profileId) : null
      let totals: HouseholdMember['totals'] = null
      if (v.progress) {
        const t = totalsFor((await deps.store.listRequests(m.profileId)).map((r) => toRow(r, now)))
        totals = { contacted: t.contacted, removed: t.removed, waiting: t.waiting, needsYou: t.needsYou }
      }
      return {
        profileId: m.profileId,
        name: customer?.legalName ?? null,
        role: m.role,
        kind: m.kind,
        status: m.status,
        inviteEmail: v.inviteEmail ? m.inviteEmail : null,
        isMe: v.isMe,
        canManage: v.canManage,
        onboardingStep: v.progress && customer ? onboardingStep(customer, deps.env.mode) : null,
        totals,
      }
    }),
  )
  return { id: household.id, name: household.name, plan: household.plan, seats: household.seats, members: out }
}

export function householdRoutes(app: Hono<Vars>, deps: Deps, input: Input) {
  const { store, env } = deps

  /** The caller's active membership, or a 404. */
  const actorOf = async (c: Context<Vars>): Promise<MemberRecord> => {
    const me = await store.membershipOf(c.get('userId'))
    if (!me || me.status !== 'active') refuse('no_household')
    return me!
  }
  const targetOf = async (actor: MemberRecord, profileId: string): Promise<MemberRecord> => {
    const t = await store.membershipOf(profileId)
    if (!t || t.householdId !== actor.householdId) refuse('not_found')
    return t!
  }
  const view = async (c: Context<Vars>) => c.json(await buildHousehold(deps, c.get('userId')))

  app.use('/api/household', async (c, next) => (env.mode === 'self' ? c.json({ error: 'not_available_in_self_mode', message: ERRORS.not_available_in_self_mode!.message }, 404) : next()))
  app.use('/api/household/*', async (c, next) => (env.mode === 'self' ? c.json({ error: 'not_available_in_self_mode', message: ERRORS.not_available_in_self_mode!.message }, 404) : next()))

  app.get('/api/household', view)

  app.post('/api/household', async (c) => {
    const { name } = await input(c, CreateHouseholdInput)
    const userId = c.get('userId')
    await store.ensureCustomer(userId)
    // Seats come from the owner's plan: Sepia Family gives 4 (billing.ts householdPlanFor).
    await store.createHousehold({ name: name.trim(), ownerProfileId: userId, ...householdPlanFor(env, await counted(deps, userId, await store.getEntitlement(userId)), Date.now()) })
    await store.addEvent(userId, { actor: 'user', kind: 'household_created', ref: null, summary: 'You created a household.' })
    return view(c)
  })

  app.post('/api/household/invites', async (c) => {
    const { email, role } = await input(c, InviteInput)
    const userId = c.get('userId')
    const actor = await actorOf(c)
    if (!canInviteAs(actor, role)) refuse('forbidden')
    if ((await store.countEvents(userId, 'household_invite_sent', Date.now() - 86_400_000)) >= INVITES_PER_DAY) refuse('rate_limited')
    const address = email.trim().toLowerCase()
    const pending = (await store.listMembers(actor.householdId)).filter((m) => m.status === 'invited' && (m.inviteExpiresAt ?? 0) > Date.now())
    if (pending.some((m) => m.inviteEmail?.toLowerCase() === address)) refuse('already_invited')

    const token = randomBytes(32).toString('base64url')
    await store.addInvite({ householdId: actor.householdId, email: address, role, tokenHash: hashInviteToken(token), expiresAt: Date.now() + INVITE_TTL_MS, invitedBy: userId })
    const [household, inviter] = await Promise.all([store.getHousehold(actor.householdId), store.getUser(userId)])
    const link = `${env.appUrl}/invite?token=${encodeURIComponent(token)}`
    await deps.mail.send({
      from: `Sepia Privacy <no-reply@${env.notifyDomain}>`,
      to: address,
      subject: `${inviter?.name || 'Someone'} invited you to their Sepia household`,
      text:
        `You are invited to join the household "${household?.name ?? ''}" on Sepia Privacy, so your own agent can get your personal data deleted from data brokers.\n\n` +
        `Accept (sign in or create an account with any email):\n\n${link}\n\n` +
        `Your letters, replies and tasks stay private to you; the household only sees your progress totals. This link works once and expires in 7 days. If you were not expecting it, ignore this email.`,
    })
    await store.addEvent(userId, { actor: 'user', kind: 'household_invite_sent', ref: null, summary: 'You invited someone to your household.' })
    deps.log.info('household invite sent', { householdId: actor.householdId, role })
    return view(c)
  })

  app.delete('/api/household/invites/:profileId', async (c) => {
    const actor = await actorOf(c)
    const target = await targetOf(actor, c.req.param('profileId'))
    if (target.status !== 'invited') refuse('not_found')
    if (!canRemove(actor, target)) refuse('forbidden')
    await store.deleteMember(actor.householdId, target.profileId)
    await store.addEvent(c.get('userId'), { actor: 'user', kind: 'household_invite_revoked', ref: null, summary: 'You revoked a household invite.' })
    return view(c)
  })

  app.post('/api/household/invites/accept', async (c) => {
    const { token } = await input(c, AcceptInviteInput)
    const userId = c.get('userId')
    await store.ensureCustomer(userId)
    const householdId = await store.acceptInvite(hashInviteToken(token), userId)
    await store.addEvent(userId, { actor: 'user', kind: 'household_joined', ref: null, summary: 'You joined a household. Your letters, replies and tasks stay private to you.' })
    deps.log.info('household invite accepted', { householdId })
    return view(c)
  })

  app.post('/api/household/dependents', async (c) => {
    const { legalName, relationship, statement } = await input(c, DependentInput)
    const userId = c.get('userId')
    const actor = await actorOf(c)
    if (!canAddPeople(actor)) refuse('forbidden')
    const profileId = newProfileId()
    await store.addDependent({ householdId: actor.householdId, profileId, relationship, createdBy: userId })
    await store.ensureCustomer(profileId)
    await store.updateCustomer(profileId, { legalName: legalName.trim() })
    // The attestation: who confirmed the right to act for this person, when, as what, and in which words. Kept
    // exactly as shown; no scan or removal runs for a dependent without it (identity.ts).
    const { at: attestedAt, version } = await recordAttestation(deps, { profileId, byUserId: userId, relationship, shown: statement, ip: clientIp(c) })
    await store.addEvent(profileId, {
      actor: 'user',
      kind: 'dependent_added',
      ref: null,
      summary: relationship === 'child' ? 'A parent or guardian added this profile and confirmed they may act for this child.' : 'A household manager added this profile and confirmed they may act for this person with their consent.',
      data: { attestedBy: userId, attestedAt, relationship, householdId: actor.householdId, attestationVersion: version },
    })
    await store.addEvent(userId, { actor: 'user', kind: 'dependent_created', ref: null, summary: 'You added someone you manage to your household.', data: { profileId } })
    return view(c)
  })

  app.delete('/api/household/members/:profileId', async (c) => {
    const userId = c.get('userId')
    const actor = await actorOf(c)
    const targetId = c.req.param('profileId')
    if (c.req.query('purge') === '1') {
      await input(c, PurgeProfileInput)
      if (targetId === userId) refuse('use_account_deletion')
      if (!canAddPeople(actor)) refuse('forbidden')
      // Including a dependent removed (detached) earlier: its data was kept until someone deletes it, and this is that.
      const target = await store.dependentIn(actor.householdId, targetId)
      if (!target) {
        if ((await store.membershipOf(targetId))?.householdId === actor.householdId) refuse('not_a_dependent')
        refuse('not_found')
      }
      await deleteProfileEverywhere(deps, targetId, { login: false, kind: 'dependent' })
      await store.addEvent(userId, { actor: 'user', kind: 'dependent_deleted', ref: null, summary: 'You permanently deleted the data of someone you managed.' })
      return view(c)
    }
    if (targetId === userId) {
      await leave(actor)
      return c.json(null)
    }
    const target = await targetOf(actor, targetId)
    if (!canRemove(actor, target)) refuse('forbidden')
    if (target.kind === 'dependent') {
      await store.markDependentRemoved(actor.householdId, target.profileId)
      const customer = await store.getCustomer(target.profileId)
      if (customer && customer.status !== 'paused') await store.updateCustomer(target.profileId, { status: 'paused' })
      await store.addEvent(target.profileId, { actor: 'user', kind: 'dependent_removed', ref: null, summary: 'Removed from the household. The agent is stopped; the data is kept until it is deleted.', data: { removedBy: userId } })
    } else {
      await store.deleteMember(actor.householdId, target.profileId)
      if (target.status === 'active') await store.addEvent(target.profileId, { actor: 'system', kind: 'household_removed', ref: null, summary: 'You were removed from a household. Your own data is unchanged.' })
    }
    return view(c)
  })

  async function leave(actor: MemberRecord) {
    if (actor.role === 'owner') {
      const others = (await store.listMembers(actor.householdId)).filter((m) => m.profileId !== actor.profileId && !(m.status === 'invited' && (m.inviteExpiresAt ?? 0) < Date.now()))
      if (others.length) refuse('owner_cannot_leave')
      await store.deleteHousehold(actor.householdId)
    } else {
      await store.deleteMember(actor.householdId, actor.profileId)
    }
    await store.addEvent(actor.profileId, { actor: 'user', kind: 'household_left', ref: null, summary: 'You left the household.' })
  }

  app.post('/api/household/leave', async (c) => {
    await leave(await actorOf(c))
    return c.json(null)
  })
}
