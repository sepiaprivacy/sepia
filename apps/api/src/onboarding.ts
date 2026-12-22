// Onboarding: profile → emails (each confirmed by a link) → authorize (cloud/dev) → mailbox → approve → done.
// The mailbox step needs no input: once everything before it is done, `advance` provisions the mailbox, writes a
// draft request for every broker and puts the "approve your first letters" card in the person's queue.

import { randomBytes } from 'node:crypto'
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
  if (onboardingStep(c, deps.env.mode) !== 'mailbox') return c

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
  const link = `${deps.env.publicUrl}/api/emails/confirm?token=${encodeURIComponent(token)}`
  await deps.mail.send({
    from: `Sepia Privacy <no-reply@${deps.env.notifyDomain}>`,
    to: address,
    subject: 'Confirm this address for Sepia',
    text: `Confirm that brokers may know you by this address, so your agent can ask them to delete it:\n\n${link}\n\nIf you did not ask for this, ignore this email.`,
  })
  await deps.store.addEvent(userId, { actor: 'system', kind: 'email_confirmation_sent', ref: null, summary: 'Confirmation link sent to an address you added.' })
}
