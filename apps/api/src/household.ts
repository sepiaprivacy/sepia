// HOUSEHOLD_ROUTES (contracts). Every route acts as the signed-in login's *own* profile (userId); the X-Sepia-Profile
// header does not change who is managing the household. Permissions come from tenancy.ts.
//
// Removal policy:
// - An adult who leaves or is removed keeps their own profile and all its data; only the membership row goes.
// - A removed dependent is detached, not deleted: their agent is paused, their row keeps removed_at, and their data
//   (requests, letters, replies) stays until someone explicitly deletes it. Nobody can open the profile afterwards.
// - `?purge=1` with { confirm: 'DELETE' } permanently deletes a dependent (active or already removed) instead:
//   account.ts deleteProfileEverywhere, the same routine as account deletion.
// - A removed dependent stays listed for the owner and admins (`removed`) with two choices: restore, or delete for
//   good. One left alone is deleted automatically after REMOVED_DEPENDENT_DAYS (account-tick.ts). No new mail is
//   stored for it meanwhile (inbound.ts).
// - The owner cannot leave while anyone else (member, invite, dependent, or a removed dependent whose data is still
//   held) is in the household; when they are alone, leaving deletes the household. There is no ownership transfer
//   route yet.
// - A managed adult has no login: the person managing them can send them a private link to see what is done in
//   their name and to stop it (shared-view.ts).

import { createHash, randomBytes } from 'node:crypto'
import { AcceptInviteInput, CreateHouseholdInput, DependentInput, InviteInput, PurgeProfileInput, REMOVED_DEPENDENT_DAYS, ShareViewInput, type Household, type HouseholdMember } from '@sepia/contracts'
import { HouseholdError, newProfileId, type MemberRecord } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { deleteProfileEverywhere } from './account.ts'
import { entitlementOf, householdPlanFor, withoutPlace } from './billing.ts'
import { ATTESTATION_VERSION, clientIp, recordAttestation } from './identity.ts'
import { invitationMail } from './account-words.ts'
import { accountMail } from './notice-email.ts'
import { asksView } from './asks.ts'
import { factsOf } from './notice-facts.ts'
import { canAddPeople, canInviteAs, canRemove, INVITE_TTL_MS, INVITES_PER_DAY, visibility, type Vars } from './tenancy.ts'
import { sendViewLink, VIEW_LINKS_PER_DAY } from './shared-view.ts'
import { askedRefs, onboardingStep, toRow, totalsFor } from './views.ts'
import type { Deps } from './wiring.ts'

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

export const hashInviteToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')

const ERRORS: Record<string, { status: 400 | 403 | 404 | 409 | 410 | 429; message: string }> = {
  not_available_in_self_mode: { status: 404, message: 'Households are not available when you run Sepia yourself.' },
  no_household: { status: 404, message: 'You are not in a household.' },
  already_in_household: { status: 409, message: 'You are already in a household. Leave it first.' },
  seats_full: { status: 409, message: 'Every place on this plan is taken. The person who has the plan can add people to it.' },
  seat_year_limit: { status: 409, message: 'A plan covers its people plus one replacement in any 12 months, and this one has reached that. A place opens a year after someone left.' },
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
  removed_dependents_remain: { status: 409, message: 'You removed someone whose data is still held. Delete it or restore them first, so nobody is left behind with no one able to delete their data.' },
  not_removed: { status: 409, message: 'That person is not waiting to be restored or deleted.' },
  attestation_changed: { status: 409, message: 'The statement you confirm has changed since this page was loaded. Reload, read it again, then confirm.' },
  not_a_managed_adult: { status: 409, message: 'A private link is for an adult you manage. A child is managed by their parent or guardian.' },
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

/** The same count as the emails and the reports make (notice-facts.ts): gone only with proof. */
async function pagesOf(deps: Deps, profileId: string): Promise<NonNullable<HouseholdMember['pages']>> {
  const { standing, possible } = factsOf(await deps.store.progressRecord(profileId), await deps.store.listListings(profileId), Date.now())
  return { up: standing.pagesUp, gone: standing.pagesGone, maybe: possible.length }
}

/** What waits for an answer about one of them. Things that can wait themselves (rank 6 and 7) are left out: they are no reason to open a page. */
async function waitsFor(deps: Deps, login: string, profileId: string): Promise<HouseholdMember['asks']> {
  const open = (await asksView(deps, login, profileId)).items.filter((a) => a.rank <= 5)
  return open[0] ? { n: open.length, title: open[0].title } : null
}

export async function buildHousehold(deps: Deps, userId: string): Promise<Household | null> {
  const me = await deps.store.membershipOf(userId)
  if (!me || me.status !== 'active') return null
  const household = await deps.store.getHousehold(me.householdId)
  if (!household) return null
  const now = Date.now()
  const members = await deps.store.listMembers(household.id)
  const noPlace = await withoutPlace(deps, members, now)
  const out: HouseholdMember[] = await Promise.all(
    members.map(async (m): Promise<HouseholdMember> => {
      const v = visibility(me, m)
      const customer = m.status === 'active' ? await deps.store.getCustomer(m.profileId) : null
      let totals: HouseholdMember['totals'] = null
      const pages = v.canManage && m.status === 'active' ? await pagesOf(deps, m.profileId) : null
      if (v.progress) {
        const [requests, open] = await Promise.all([deps.store.listRequests(m.profileId), deps.store.listTasks(m.profileId, 'open')])
        const asked = askedRefs(open)
        const t = totalsFor(requests.map((r) => toRow(r, now, asked)))
        // What needs the person is their open cards, whether or not a card is about a request.
        totals = { contacted: t.contacted, removed: t.removed, waiting: t.waiting, needsYou: open.length }
      }
      return {
        profileId: m.profileId,
        // A legal name is shown to the person themselves and to the owner and admins, not to every member.
        name: v.isMe || v.progress ? (customer?.legalName ?? null) : null,
        role: m.role,
        kind: m.kind,
        status: m.status,
        inviteEmail: v.inviteEmail ? m.inviteEmail : null,
        isMe: v.isMe,
        canManage: v.canManage,
        onboardingStep: v.progress && customer ? onboardingStep(customer, deps.env.mode) : null,
        totals,
        ...(v.canManage && m.kind === 'dependent' ? { relationship: m.relationship } : {}),
        ...(pages ? { pages, asks: await waitsFor(deps, userId, m.profileId) } : {}),
        ...(v.progress && noPlace.ids.has(m.profileId) ? { covered: false as const } : {}),
      }
    }),
  )
  const admin = canAddPeople(me)
  const removed = admin
    ? await Promise.all(
        (await deps.store.listDependents(household.id))
          .filter((d) => d.removedAt != null)
          .map(async (d) => ({ profileId: d.profileId, name: (await deps.store.getCustomer(d.profileId))?.legalName ?? null, removedAt: d.removedAt!, deleteAt: d.removedAt! + REMOVED_DEPENDENT_DAYS * 86_400_000 })),
      )
    : []
  return { id: household.id, name: household.name, plan: household.plan, seats: household.seats, members: out, ...(noPlace.held ? { placeHeld: true as const } : {}), ...(admin ? { removed } : {}) }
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
    // Seats come from the owner's plan: as many as it is for people (billing.ts householdPlanFor).
    await store.createHousehold({ name: name.trim(), ownerProfileId: userId, ...householdPlanFor(env, await entitlementOf(deps, userId), Date.now()) })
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
    const inviter = await store.getUser(userId)
    const link = `${env.appUrl}/invite?token=${encodeURIComponent(token)}`
    await deps.mail.send({
      to: address,
      ...accountMail(deps, invitationMail({ inviter: inviter?.name || null, url: link })),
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
    const { legalName, relationship, statementVersion } = await input(c, DependentInput)
    const userId = c.get('userId')
    const actor = await actorOf(c)
    if (!canAddPeople(actor)) refuse('forbidden')
    // The client says which statement it showed. Another version is not what will be stored, so it is refused.
    if (statementVersion !== ATTESTATION_VERSION) refuse('attestation_changed')
    const profileId = newProfileId()
    await store.addDependent({ householdId: actor.householdId, profileId, relationship, createdBy: userId })
    await store.ensureCustomer(profileId)
    await store.updateCustomer(profileId, { legalName: legalName.trim() })
    // The attestation: who confirmed the right to act for this person, when, as what, and in which words (the
    // server's own). No scan or removal runs for a dependent without it (identity.ts).
    const { at: attestedAt, version } = await recordAttestation(deps, { profileId, byUserId: userId, relationship, ip: clientIp(c) })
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
      // Nothing queued or scheduled runs for them any more.
      await deps.jobs.forget(target.profileId)
      await store.addEvent(target.profileId, { actor: 'user', kind: 'dependent_removed', ref: null, summary: `Removed from the household. The agent is stopped. The data is kept for ${REMOVED_DEPENDENT_DAYS} days, then deleted, unless it is deleted or restored sooner.`, data: { removedBy: userId } })
    } else {
      await store.deleteMember(actor.householdId, target.profileId)
      if (target.status === 'active') await store.addEvent(target.profileId, { actor: 'system', kind: 'household_removed', ref: null, summary: 'You were removed from a household. Your own data is unchanged.' })
    }
    return view(c)
  })

  /** POST /api/household/members/:profileId/restore: a removed dependent comes back (their agent stays paused). */
  app.post('/api/household/members/:profileId/restore', async (c) => {
    const userId = c.get('userId')
    const actor = await actorOf(c)
    if (!canAddPeople(actor)) refuse('forbidden')
    const targetId = c.req.param('profileId')
    const target = await store.dependentIn(actor.householdId, targetId)
    if (!target) refuse('not_found')
    if (target!.removedAt == null) refuse('not_removed')
    const household = await store.getHousehold(actor.householdId)
    const taken = (await store.listMembers(actor.householdId)).filter((m) => !(m.status === 'invited' && (m.inviteExpiresAt ?? 0) < Date.now())).length
    if (!household || taken >= household.seats) refuse('seats_full')
    await store.restoreDependent(actor.householdId, targetId)
    await store.addEvent(targetId, { actor: 'user', kind: 'dependent_restored', ref: null, summary: 'Restored to the household. The agent stays paused until it is resumed in Settings.', data: { restoredBy: userId } })
    return view(c)
  })

  /** POST /api/household/members/:profileId/share: mail a managed adult the private link to their own page. */
  app.post('/api/household/members/:profileId/share', async (c) => {
    const userId = c.get('userId')
    const actor = await actorOf(c)
    if (!canAddPeople(actor)) refuse('forbidden')
    const { email } = await input(c, ShareViewInput)
    const target = await targetOf(actor, c.req.param('profileId'))
    if (target.kind !== 'dependent' || target.relationship !== 'managed_adult') refuse('not_a_managed_adult')
    if ((await store.countEvents(target.profileId, 'view_link_sent', Date.now() - 86_400_000)) >= VIEW_LINKS_PER_DAY) refuse('rate_limited')
    await sendViewLink(deps, { profileId: target.profileId, createdBy: userId, email })
    return c.json({ ok: true })
  })

  async function leave(actor: MemberRecord) {
    if (actor.role === 'owner') {
      const others = (await store.listMembers(actor.householdId)).filter((m) => m.profileId !== actor.profileId && !(m.status === 'invited' && (m.inviteExpiresAt ?? 0) < Date.now()))
      if (others.length) refuse('owner_cannot_leave')
      // Deleting the household would delete the last link to a removed dependent's data: nobody could erase it then.
      if ((await store.listDependents(actor.householdId)).some((d) => d.removedAt != null)) refuse('removed_dependents_remain')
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
