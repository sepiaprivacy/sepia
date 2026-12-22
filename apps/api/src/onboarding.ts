// Onboarding: profile → emails (each confirmed by a link) → authorize (cloud/dev) → mailbox → approve → done.
// The mailbox step needs no input: once everything before it is done, `advance` provisions the mailbox, writes a
// draft request for every broker and puts the "approve your first letters" card in the person's queue.

import { brokers, lettersFor, type BrokerRecord } from '@sepia/broker-data'
import { newRef, newRequest, type Request } from '@sepia/core'
import type { Customer } from '@sepia/db'
import { startScan } from './people-search.ts'
import { onboardingStep } from './views.ts'
import type { Deps } from './wiring.ts'

/** Version of the authorization text the person signs; bump when the text changes. */
export const AUTHORIZATION_VERSION = '2026-12-01'

export class OnboardingError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 409,
  ) {
    super(message)
  }
}

export function mailboxHint(legalName: string): string {
  return (
    legalName
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => p.replace(/[^a-z0-9]/g, ''))
      .filter(Boolean)
      .slice(0, 2)
      .join('.') || 'me'
  )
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
  if (onboardingStep(c, deps.env.mode) !== 'mailbox') return c

  let mailbox = deps.env.mode === 'self' && deps.env.selfMailbox ? deps.env.selfMailbox : await deps.mail.provisionMailbox(mailboxHint(c.legalName!))
  // Never hand out the address of a deleted profile (account.ts tombstones it): its old brokers may still write to it.
  for (let i = 0; deps.env.mode !== 'self' && (await deps.store.isMailboxTombstoned(mailbox)); i++) {
    if (i >= 10) throw new OnboardingError('Could not create a fresh mailbox; try again')
    mailbox = await deps.mail.provisionMailbox(mailboxHint(c.legalName!))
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
      body: `Your agent is ready to write to ${seeded} data brokers from ${mailbox}, a few dozen a day. Approve to start.`,
      options: ['Approve'],
    })
  }
  return c
}

export async function approveFirstLetters(deps: Deps, userId: string): Promise<void> {
  const c = await deps.store.ensureCustomer(userId)
  const step = onboardingStep(c, deps.env.mode)
  if (step === 'done') return
  if (step !== 'approve') throw new OnboardingError(`Finish the "${step}" step first`)
  const at = Date.now()
  await deps.store.updateCustomer(userId, { firstLettersApprovedAt: at, status: 'active' })
  for (const t of await deps.store.listTasks(userId, 'open')) {
    if (t.kind === 'approve_first_letters') await deps.store.resolveTask(userId, t.id, 'Approve')
  }
  await deps.store.addEvent(userId, { actor: 'user', kind: 'approved', ref: null, summary: 'You approved the first letters. Your agent is starting.' })
  await deps.jobs.enqueueTurn(userId, { type: 'tick' })
  // The free audit: the first people-search scan starts now (then the daily tick keeps it monthly).
  if (!(await deps.store.latestScan(userId))) await startScan(deps, userId, 'scheduled')
}

export async function sendEmailConfirmation(deps: Deps, userId: string, address: string): Promise<void> {
  const { token, alreadyVerified } = await deps.store.addKnownEmail(userId, address)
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
      // self: the person's own mailbox is the only address the driver may send from (there is no notify domain).
      from: self ? `Sepia Privacy <${self}>` : `Sepia Privacy <no-reply@${deps.env.notifyDomain}>`,
      to: address,
      subject: 'Confirm this address for Sepia',
      text: `Confirm that brokers may know you by this address, so your agent can ask them to delete it:\n\n${link}\n\nIf you did not ask for this, ignore this email.`,
    })
  } catch (err) {
    if (!self) throw err
    // The person runs this themselves: say what to fix instead of a bare server error.
    deps.log.error('confirmation email failed', { err })
    throw new OnboardingError('Sepia could not send the confirmation email from your mailbox. Check the SMTP settings in .env, restart, then add the address again.')
  }
  await deps.store.addEvent(userId, { actor: 'system', kind: 'email_confirmation_sent', ref: null, summary: 'Confirmation link sent to an address you added.' })
}
