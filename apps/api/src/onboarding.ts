// Onboarding: profile → authorize (cloud/dev) → mailbox → approve → done. Emails are added at any point, each
// confirmed by a link (the sign-in email needs none), and are never required: letters list the confirmed ones.
// The mailbox step needs no input: once everything before it is done, `advance` provisions the mailbox, writes a
// draft request for every broker and puts the "approve your first letters" card in the person's queue.

import { randomBytes } from 'node:crypto'
import { createBrokerDirectory, letterQueue, readConfig, withPlaybook } from '@sepia/agent'
import { brokers, lettersFor, type BrokerRecord } from '@sepia/broker-data'
import type { LetterPreview } from '@sepia/contracts'
import { letter, newRef, newRequest, type Request } from '@sepia/core'
import type { Customer } from '@sepia/db'
import { AUDIT_ONLY_REFUSAL } from './audit-only.ts'
import { removalAccess } from './billing.ts'
import { awaitsApproval, scanMayUseAi, startScan, wakeAgentIfDue } from './people-search.ts'
import { confirmMail } from './account-words.ts'
import { accountMail } from './notice-email.ts'
import { BROKERS, brokerSite, onboardingStep } from './views.ts'
import type { Deps } from './wiring.ts'

export { AUTHORIZATION_VERSION } from './authorization.ts'

export class OnboardingError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 409,
  ) {
    super(message)
  }
}

/**
 * The first part of a new mailbox address: random, with nothing of the person in it. The address is stored readable
 * (inbound mail is looked up by it) and shows in mail logs and at every broker, so it must not carry a name. Mailboxes
 * made before this keep their address: brokers already answer to it.
 */
export function mailboxHint(): string {
  return `m${randomBytes(5).toString('hex')}`
}

/**
 * One draft per broker we can reach that holds data on people where the customer lives (a broker listed for EU
 * residents only gets no letter from a US customer): by email when it has an address, otherwise through its web
 * form. Platforms, phone companies and work-contact lists are not in the batch; they wait for the person to ask.
 */
export function draftsFor(c: Pick<Customer, 'jurisdiction'>, list: readonly BrokerRecord[] = brokers): Request[] {
  if (!c.jurisdiction) return []
  return lettersFor(list, c.jurisdiction).map((b) => newRequest(newRef(), b.id, c.jurisdiction!, b.email ? 'email' : 'form'))
}

export async function advance(deps: Deps, userId: string): Promise<Customer> {
  let c = await deps.store.ensureCustomer(userId)
  // Audit only: there is no mailbox to set up and nothing to write. The step stays open until removal is turned on.
  if (deps.env.auditOnly || onboardingStep(c, deps.env.mode) !== 'mailbox') return c

  let mailbox = deps.env.mode === 'self' && deps.env.selfMailbox ? deps.env.selfMailbox : await deps.mail.provisionMailbox(mailboxHint())
  // Never hand out the address of a deleted profile (account.ts tombstones it): its old brokers may still write to
  // it. Nor one somebody has (the address is random, so this is a matter of luck, not of two people's names).
  for (let i = 0; deps.env.mode !== 'self' && ((await deps.store.isMailboxTombstoned(mailbox)) || (await deps.store.findCustomerByMailbox(mailbox))); i++) {
    if (i >= 10) throw new OnboardingError('Could not create a fresh mailbox; try again')
    mailbox = await deps.mail.provisionMailbox(mailboxHint())
  }
  c = await deps.store.updateCustomer(userId, { mailbox })
  const seeded = await deps.store.seedRequests(userId, draftsFor(c))
  await deps.store.addEvent(userId, { actor: 'system', kind: 'mailbox_ready', ref: null, summary: `Your mailbox ${mailbox} is ready; ${seeded} brokers are queued.`, data: { seeded } })

  const open = await deps.store.listTasks(userId, 'open')
  if (!open.some((t) => t.kind === 'approve_first_letters')) {
    await deps.store.addTask(userId, {
      ref: null,
      kind: 'approve_first_letters',
      title: 'Approve your first letters',
      body: `Your agent is ready to write to ${seeded} data brokers from ${mailbox}, a batch every day. Approve to start.`,
      options: ['Approve'],
    })
  }
  return c
}

/** The order letters go out, as the agent's own directory has it. */
const DIRECTORY = createBrokerDirectory()

/**
 * What the person approves: the first letter as it will be sent, and who the first day's letters go to. It is made
 * the way the agent sends: the same queue (`letterQueue`), the same profile (`store.getProfile`: only the addresses
 * chosen for letters, the agent line, the guardian's voice) and the same template (`core.letter`). So the letter on
 * the approval screen is the letter that goes out, word for word.
 */
export async function letterPreview(deps: Deps, userId: string): Promise<LetterPreview> {
  // The pace of the plan in effect. Only yearly plans are sold; a monthly period that arrives anyway sends fewer
  // first letters a day (docs/billing.md, "Pacing").
  const config = readConfig(deps.env.raw)
  const perDay = (await removalAccess(deps, userId)).period === 'monthly' ? config.lettersPerDayMonthly : config.lettersPerDay
  const [profile, requests] = await Promise.all([deps.store.getProfile(userId), deps.store.listRequests(userId)])
  if (!profile) return { letter: null, first: [], perDay, total: 0 }
  // With what the playbook knows, as the agent sends: a company whose letters get nowhere is asked through its form.
  const directory = deps.env.playbook.on ? withPlaybook(DIRECTORY, await deps.playbook.routes().catch((err) => (deps.log.error('the playbook could not be read', { err }), undefined))) : DIRECTORY
  const byForm = new Set((directory.formFirst?.(profile.jurisdiction) ?? []).map((b) => b.id))
  const queue = letterQueue(directory, requests, profile.jurisdiction).filter((q) => !byForm.has(q.broker.id))
  const row = (id: string, name: string) => ({ id, name, site: brokerSite(BROKERS.get(id)) })
  const head = queue[0]
  // Before the mailbox step there are no drafts yet: the same letter under a reference that only stands in for one.
  const l = head && letter({ kind: 'request', profile: { ...profile, replyTo: profile.replyTo || 'your private Sepia address' }, broker: head.broker, request: head.draft ?? newRequest('req-0000000000000000', head.broker.id, profile.jurisdiction), now: Date.now() })
  return {
    letter: head && l ? { broker: head.broker.name, site: brokerSite(BROKERS.get(head.broker.id)), from: l.from, to: l.to, subject: l.subject, body: l.body } : null,
    first: queue.slice(0, perDay).map((q) => row(q.broker.id, q.broker.name)),
    perDay,
    total: queue.length,
  }
}

export async function approveFirstLetters(deps: Deps, userId: string): Promise<void> {
  if (deps.env.auditOnly) throw new OnboardingError(AUDIT_ONLY_REFUSAL.message)
  const c = await deps.store.ensureCustomer(userId)
  const step = onboardingStep(c, deps.env.mode)
  if (step === 'done') return
  if (step !== 'approve') throw new OnboardingError(`Finish the "${step}" step first`)
  const held = awaitsApproval(deps, c)
  const at = Date.now()
  await deps.store.updateCustomer(userId, { firstLettersApprovedAt: at, status: 'active' })
  for (const t of await deps.store.listTasks(userId, 'open')) {
    if (t.kind === 'approve_first_letters') await deps.store.resolveTask(userId, t.id, 'Approve')
  }
  await deps.store.addEvent(userId, { actor: 'user', kind: 'approved', ref: null, summary: `You approved the first letters.${(await deps.outbound.lettersWait()) ? '' : ' Your agent is starting.'}` })
  await deps.jobs.enqueueTurn(userId, { type: 'tick' })
  // The audit ran when the profile was saved (profile.ts). A plan that searches more sites gets its full scan now,
  // not at the next daily tick; a profile never scanned gets its first.
  const last = await deps.store.latestScan(userId)
  if (!last || (last.trigger === 'audit' && last.status !== 'running' && (await scanMayUseAi(deps, userId)))) await startScan(deps, userId, 'scheduled')
  // Listings the person said are theirs, in an audit or since, were waiting for this approval.
  if (held) await wakeAgentIfDue(deps, userId)
}

export async function sendEmailConfirmation(deps: Deps, userId: string, address: string, opts: { letters?: boolean } = {}): Promise<void> {
  if (deps.env.auditOnly) throw new OnboardingError(AUDIT_ONLY_REFUSAL.message)
  const { token, alreadyVerified } = await deps.store.addKnownEmail(userId, address, opts)
  if (alreadyVerified || !token) return
  const self = deps.env.mode === 'self' ? deps.env.selfMailbox : null
  // self: the mailbox Sepia sends from is already proven (its app password is in the settings), so it needs no link.
  if (self && address.trim().toLowerCase() === self.toLowerCase()) {
    await deps.store.confirmEmailToken(token)
    await deps.store.addEvent(userId, { actor: 'user', kind: 'email_confirmed', ref: null, summary: 'You added the mailbox Sepia sends from.' })
    return
  }
  const link = `${deps.env.publicUrl}/api/emails/confirm?token=${encodeURIComponent(token)}`
  try {
    await deps.mail.send({
      ...accountMail(deps, confirmMail(link)),
      // self: the person's own mailbox is the only address the driver may send from (there is no notify domain).
      ...(self ? { from: `Sepia Privacy <${self}>` } : {}),
      to: address,
    })
  } catch (err) {
    if (!self) throw err
    // The person runs this themselves: say what to fix instead of a bare server error.
    deps.log.error('confirmation email failed', { err })
    throw new OnboardingError('Sepia could not send the confirmation email from your mailbox. Check the SMTP settings in .env, restart, then add the address again.')
  }
  await deps.store.addEvent(userId, { actor: 'system', kind: 'email_confirmation_sent', ref: null, summary: 'Confirmation link sent to an address you added.' })
}
