// The deterministic executor of `core` transition effects. No model is involved: `core.transition()` decides what has
// to happen, this does it. Letters come only from `core.letter()`.
//
// A step that sends a letter is only recorded once the letter has gone (`applyTransition`). A send that fails leaves
// the request as it was, so the next run tries again and a later letter never says "I sent a reminder" when none went.

import type { MailDriver, Store, Task } from '@sepia/contracts'
import { law, letter, letterRecipient, regulatorIn, transition, type Broker, type Effect, type LetterKind, type Request, type SayLine, type Transition } from '@sepia/core'

export type AgentProfile = NonNullable<Awaited<ReturnType<Store['getProfile']>>>

/** Store methods this file uses when the store has them (the Postgres store does; a bare contracts Store may not). */
type EffectStore = Store & {
  openTasks?(userId: string): Promise<Task[]>
  resolveTask?(userId: string, id: string, answer: string | null, status?: 'done' | 'dismissed'): Promise<unknown>
}

export interface EffectContext {
  userId: string
  store: Store
  mail: MailDriver
  profile: AgentProfile
  broker: Broker
  /**
   * `applyEffects`: the request as it is after the transition that produced the effects (already saved).
   * `applyTransition`: the request as it is saved now, before the transition.
   */
  request: Request
  /**
   * The request as it was before that transition. If the operator's hold refuses a letter, this is saved back, so the
   * same step (the reminder, the final notice, the answer to a reply) is due again once the hold is cleared.
   */
  before?: Request
  now: number
  /** One more sentence for a reminder or final notice to this company, from the fixed list (core letters.ts). */
  say?: SayLine | null
  /**
   * True while the model is running this turn: a `form` effect is left for the model's `fill_form` call. When false
   * (deadline handling, API-side transitions), a wake-up is scheduled so an agent turn picks the form up.
   */
  agentRunning?: boolean
  /** Called with every wake-up time this scheduled, so the runner can report the next wake. */
  onWake?: (at: number) => void
}

export interface EffectOutcome {
  effect: Effect['type']
  ok: boolean
  /** For the model and the logs. */
  note: string
  /** For the person, when the note is not written for them. Empty: nothing to tell. */
  tell?: string
}

export const LETTER_LABEL: Record<LetterKind, string> = {
  request: 'deletion request',
  reminder: 'reminder',
  final_notice: 'final notice',
  refuse_id: 'reply refusing to send ID',
  more_info: 'reply with the details we can share',
  refusal_response: 'reply contesting the refusal',
  deletion_followup: 'follow-up asking for deletion',
  authorization: 'reply with your signed authorization',
  confirm_by_reply: 'letter confirming the request in place of their link',
  form_fallback: 'letter saying the emailed request stands',
  rerequest: 'renewed deletion request',
}

/** Every answer on a card has an effect (apps/api/src/answers.ts). Keep the two in step. */
export const UNCLEAR_OPTIONS = ['They deleted my data', 'Keep asking them', 'Skip this broker']
export const VOUCH_OPTIONS = ['It is genuine', 'Ignore it']

const TASK_TEXT: Record<'unclear_reply' | 'form_blocked', (b: Broker) => { title: string; body: string; options: string[] }> = {
  unclear_reply: (b) => ({
    title: `${b.name} sent a reply your agent could not sort`,
    body: `You can read it on the request page. If it says your data is deleted, say so and the request closes. Otherwise your agent keeps asking them, or you can skip this broker.`,
    options: UNCLEAR_OPTIONS,
  }),
  form_blocked: (b) => ({ title: `${b.name}'s web form needs you`, body: '', options: ['I submitted it myself', 'Skip this broker'] }),
}

const HOUR = 3_600_000
const sameAddress = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

/** The Message-ID of the first letter we sent for this request, so follow-ups thread under it. */
async function threadOf(ctx: EffectContext): Promise<string | undefined> {
  const sent = await ctx.store.sentMessageIds(ctx.userId)
  for (const [messageId, ref] of sent) if (ref === ctx.request.ref) return messageId
  return undefined
}

/**
 * Builds a letter with `core.letter()`, sends it from the customer's mailbox and stores it. It goes to the address the
 * broker answered from when we know one, as a reply to the broker's own message, so it lands in their ticket. If that
 * address no longer takes mail, the listed address is used and the returned request forgets the reply address: the
 * caller saves it. Nothing here saves a request.
 */
export async function sendLetter(ctx: EffectContext, kind: LetterKind): Promise<{ messageId: string; request: Request }> {
  const first = kind === 'request' ? undefined : await threadOf(ctx)
  const post = async (request: Request) => {
    const l = letter({ kind, profile: ctx.profile, broker: ctx.broker, request, now: ctx.now, ...(ctx.say && (kind === 'reminder' || kind === 'final_notice') ? { say: ctx.say } : {}) })
    const replyingTo = kind === 'request' ? undefined : request.replyMessageId ?? first
    const references = [first, request.replyMessageId].filter((id): id is string => !!id)
    const mail = { from: l.from, to: l.to, subject: l.subject, text: l.body, ...(replyingTo ? { inReplyTo: replyingTo, references: [...new Set(references)] } : {}) }
    const { messageId } = await ctx.mail.send(mail)
    await ctx.store.addMessage(ctx.userId, { ref: request.ref, direction: 'out', mail, messageId })
    return { messageId, request }
  }
  const { request, broker } = ctx
  try {
    return await post(request)
  } catch (err) {
    const listed = request.emailDead ? undefined : broker.email
    if (!isDeadRecipient(err) || !request.replyTo || !listed || sameAddress(request.replyTo, listed)) throw err
    const { replyTo: _gone, replyMessageId: _thread, ...rest } = request
    await ctx.store.addEvent(ctx.userId, { actor: 'system', kind: 'reply_address_dead', ref: request.ref, summary: `The address ${broker.name} answered from no longer takes mail. Using their listed address.` })
    return post(rest)
  }
}

/**
 * True for a send error saying the recipient will never take our mail (Postmark 406 inactive recipient, invalid
 * address: `MailSendError.deadRecipient` in @sepia/mail). Checked structurally: this package does not depend on it.
 */
export function isDeadRecipient(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { deadRecipient?: unknown }).deadRecipient === true
}

/**
 * True for an error saying outgoing letters and forms are on hold (the operator's switch: `OutboundPausedError` in
 * apps/api/src/ops.ts). Checked structurally, like `isDeadRecipient`. It is never recorded as a failed letter: the
 * turn stops and the work stays due.
 */
export function isHeld(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { held?: unknown }).held === true
}

/**
 * True for an error saying that letters wait while everything else goes on: the month's email plan is nearly used up
 * and the rest is kept for sign-in links (`LettersWaitError` in apps/api/src/ops.ts). Not a failed letter, and no
 * reason to stop the turn: the step stays due and the daily run tries it again.
 */
export function isLettersWait(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { lettersWait?: unknown }).lettersWait === true
}

/** The broker's address does not accept mail: its web form next, or nothing left to try. */
export function brokerHasForm(broker: Broker): boolean {
  return !!(broker.formUrl ?? broker.privacyUrl ?? broker.website)
}

/**
 * A letter to the broker bounced for good (a hard bounce reported by the provider, or a send refused because the
 * address is dead). `recipient` is the address that bounced, when the caller knows it. Only a bounce of the broker's
 * listed address (or one whose address is unknown) can close that channel: `core.transition()` then moves the
 * request to its web form, or closes it as bounced. A bounce of the address the broker answered from only forgets
 * that address. A bounce of any other address changes nothing: it is a repeated or late report about a reply
 * address already given up, and the listed address never bounced.
 * Returns null when nothing changed (already closed, already waiting for the form, or not the listed address).
 */
export async function bounceRequest(ctx: EffectContext, detail: string, recipient?: string): Promise<EffectOutcome[] | null> {
  const { store, userId, broker, request } = ctx
  if (recipient && !sameAddress(recipient, broker.email)) {
    if (!sameAddress(recipient, request.replyTo)) return null
    const { replyTo: _gone, replyMessageId: _thread, ...rest } = request
    await store.saveRequest(userId, rest)
    await store.addEvent(userId, { actor: 'system', kind: 'reply_address_dead', ref: request.ref, summary: `The address ${broker.name} answered from no longer takes mail. Using their listed address.`, data: { detail } })
    return []
  }
  // The listed address bounced, but the broker answers from another one that works: nothing to change.
  if (recipient && request.replyTo && !sameAddress(recipient, request.replyTo)) return null
  if (request.state === 'form_needed') return null
  const address = recipient ?? (request.emailDead ? undefined : broker.email) ?? request.replyTo
  const t = transition(request, { type: 'bounced', at: ctx.now, hasForm: brokerHasForm(broker), ...(address ? { address } : {}) })
  if (t.request === request) return null
  await store.saveRequest(userId, t.request)
  const next = t.request.state === 'form_needed' ? 'Trying their web form instead.' : 'There is no other way to reach them, so the request is closed.'
  await store.addEvent(userId, { actor: 'system', kind: 'letter_bounced', ref: request.ref, summary: `${broker.name}'s email address does not accept mail. ${next}`, data: { detail } })
  return applyEffects(t.effects, { ...ctx, request: t.request })
}

/**
 * Carries out a transition: sends its letters first, and only then saves the new request and applies the rest. If a
 * letter cannot be sent the request stays exactly as it was (`applied: false`) and a wake-up in an hour tries again;
 * a dead address is handled as a bounce. A letter that has to wait (`isLettersWait`) changes nothing and is not
 * written down as a failure. `ctx.request` is the request as it is saved now.
 */
export async function applyTransition(ctx: EffectContext, t: Transition): Promise<{ applied: boolean; request: Request; outcomes: EffectOutcome[]; sendingDown?: true; lettersWait?: true }> {
  const { store, userId, broker } = ctx
  const before = ctx.request
  let after = t.request
  const outcomes: EffectOutcome[] = []
  const done = new Set<Effect>()
  for (const effect of t.effects) {
    // No address to write to: `applyEffects` sends a reminder through the web form, and reports anything else.
    if (effect.type !== 'send' || !letterRecipient(broker, after)) continue
    const label = LETTER_LABEL[effect.letter]
    try {
      after = (await sendLetter({ ...ctx, request: after }, effect.letter)).request
      await store.addEvent(userId, { actor: 'system', kind: 'letter_sent', ref: after.ref, summary: `Sent a ${label} to ${broker.name}.`, data: { letter: effect.letter } })
      outcomes.push({ effect: 'send', ok: true, note: `sent ${label}` })
      done.add(effect)
    } catch (err) {
      // The operator's hold refused the letter: not a failure. Nothing was saved, so the same step is due again once
      // the hold is cleared, and the turn stops (the runner rethrows this).
      if (isHeld(err)) throw err
      if (isLettersWait(err)) return { applied: false, request: before, outcomes: [...outcomes, { effect: 'send', ok: false, note: `the ${label} waits: no letters go out right now`, tell: `the ${label} waits its turn and goes out by itself` }], lettersWait: true }
      const reason = err instanceof Error ? err.message : String(err)
      await store.addEvent(userId, { actor: 'system', kind: 'letter_failed', ref: before.ref, summary: `Could not send a ${label} to ${broker.name}. Your agent will try again.`, data: { letter: effect.letter, error: reason } })
      outcomes.push({ effect: 'send', ok: false, note: `could not send ${label}: ${reason}`, tell: `could not send the ${label} yet, so your agent tries again` })
      if (isDeadRecipient(err)) {
        outcomes.push(...((await bounceRequest({ ...ctx, request: before }, reason)) ?? []))
        return { applied: false, request: before, outcomes }
      }
      // Not this broker's address: our sending failed. Try again in an hour; the caller stops sending for now.
      await store.scheduleWake(userId, ctx.now + HOUR, { type: 'deadline', ref: before.ref })
      ctx.onWake?.(ctx.now + HOUR)
      return { applied: false, request: before, outcomes, sendingDown: true }
    }
  }
  await store.saveRequest(userId, after)
  outcomes.push(...(await applyEffects(t.effects.filter((e) => !done.has(e)), { ...ctx, request: after })))
  return { applied: true, request: after, outcomes }
}

/** The request closed, so nothing about it is waiting on the person any more: its open cards go. */
async function dismissCards(ctx: EffectContext): Promise<void> {
  const store = ctx.store as EffectStore
  if (!store.openTasks || !store.resolveTask) return
  for (const t of await store.openTasks(ctx.userId)) if (t.ref === ctx.request.ref && t.status === 'open') await store.resolveTask(ctx.userId, t.id, null, 'dismissed')
}

export async function applyEffects(effects: readonly Effect[], ctx: EffectContext): Promise<EffectOutcome[]> {
  const { store, userId, broker, request } = ctx
  const ref = request.ref
  const outcomes: EffectOutcome[] = []
  const wake = async (at: number) => {
    await store.scheduleWake(userId, at, { type: 'deadline', ref })
    ctx.onWake?.(at)
  }

  for (const effect of effects) {
    switch (effect.type) {
      case 'send': {
        const label = LETTER_LABEL[effect.letter]
        // No address that takes mail: the reminder or final notice is the same request through the web form again.
        if (!letterRecipient(broker, request) && (effect.letter === 'reminder' || effect.letter === 'final_notice')) {
          await store.saveRequest(userId, { ...request, state: 'form_needed' })
          if (!ctx.agentRunning) await wake(ctx.now)
          outcomes.push({ effect: 'send', ok: true, note: `${broker.name} takes no email: sending the ${label} through its web form` })
          break
        }
        try {
          const sent = await sendLetter(ctx, effect.letter)
          if (sent.request !== request) await store.saveRequest(userId, sent.request)
          await store.addEvent(userId, { actor: 'system', kind: 'letter_sent', ref, summary: `Sent a ${label} to ${broker.name}.`, data: { letter: effect.letter } })
          outcomes.push({ effect: 'send', ok: true, note: `sent ${label}` })
        } catch (err) {
          if (isHeld(err) || isLettersWait(err)) {
            // Not a failure. The request goes back to where it was; on a hold the turn stops (the runner rethrows this).
            if (ctx.before) await store.saveRequest(userId, ctx.before)
            throw err
          }
          const reason = err instanceof Error ? err.message : String(err)
          await store.addEvent(userId, { actor: 'system', kind: 'letter_failed', ref, summary: `Could not send a ${label} to ${broker.name}: ${reason}`, data: { letter: effect.letter } })
          outcomes.push({ effect: 'send', ok: false, note: `could not send ${label}: ${reason}`, tell: `could not send the ${label} yet, so your agent tries again` })
          if (isDeadRecipient(err)) outcomes.push(...((await bounceRequest(ctx, reason)) ?? []))
        }
        break
      }
      case 'schedule':
        await wake(effect.at)
        outcomes.push({ effect: 'schedule', ok: true, note: `next check ${new Date(effect.at).toISOString().slice(0, 10)}` })
        break
      case 'cancel_schedule':
        // Timers are not deleted: a deadline wake for a closed request, or one before the current due date, is a
        // no-op in `core.transition()`.
        await dismissCards(ctx)
        outcomes.push({ effect: 'cancel_schedule', ok: true, note: 'pending timers become no-ops' })
        break
      case 'form':
        if (!ctx.agentRunning) await wake(ctx.now)
        outcomes.push({ effect: 'form', ok: true, note: ctx.agentRunning ? `form needed: call fill_form("${ref}")` : 'form needed: agent woken to fill it', tell: '' })
        break
      case 'verify': {
        await store.addEvent(userId, { actor: 'system', kind: 'verify_needed', ref, summary: `${broker.name} asked to confirm the request by a link. Your agent will open it.` })
        outcomes.push({ effect: 'verify', ok: true, note: `confirmation needed: call open_verification_link("${ref}"); code stored the link from the broker's email and opens it by itself if you do not`, tell: '' })
        break
      }
      case 'hold':
        outcomes.push({ effect: 'hold', ok: true, note: 'held: the reply came from an address not seen for this broker before, so it changes nothing until that address is checked' })
        break
      case 'complaint': {
        // No card per broker: the API gathers these into one packet per regulator and one weekly card (complaints.ts).
        const regulator = regulatorIn(law(request.jurisdiction), 'your')
        // A broker with no email address gets its reminders through its web form, and those visits can fail: say only
        // what is certain. The dated record of each try is in the request's history.
        const silence = request.channel === 'form' ? 'did not complete the request submitted through its web form (Sepia tried to remind it through the same form)' : 'did not complete the request after a reminder and a final notice'
        const why = effect.reason === 'refused' ? 'refused twice' : silence
        await store.addEvent(userId, { actor: 'system', kind: 'complaint_ready', ref, summary: `${broker.name} ${why}. It goes into your complaint packet for ${regulator}.`, data: { reason: effect.reason } })
        outcomes.push({ effect: 'complaint', ok: true, note: `added to the complaint packet for ${regulator}` })
        break
      }
      case 'task': {
        const text = TASK_TEXT[effect.kind](broker)
        const kind: Task['kind'] = effect.kind
        const open = (await (store as EffectStore).openTasks?.(userId)) ?? []
        // One card per request and kind: a second unclear reply does not stack a second card.
        if (!open.some((t) => t.ref === ref && t.kind === kind && t.status === 'open')) await store.addTask(userId, { ref, kind, title: text.title, body: text.body || effect.note, options: text.options })
        outcomes.push({ effect: 'task', ok: true, note: `asked the customer: ${text.title}`, tell: 'a card asks you about it' })
        break
      }
    }
  }
  return outcomes
}

export function describeOutcomes(outcomes: readonly EffectOutcome[]): string {
  return outcomes.filter((o) => o.effect !== 'cancel_schedule').map((o) => (o.ok ? o.note : `FAILED: ${o.note}`)).join('; ')
}

/** The same for the person's activity feed and the request's timeline: no tool names, no error text, nothing that is not theirs. */
export function tellOutcomes(outcomes: readonly EffectOutcome[]): string {
  const told = outcomes.filter((o) => o.effect !== 'cancel_schedule').map((o) => o.tell ?? o.note).filter(Boolean).join('; ')
  return told ? told.charAt(0).toUpperCase() + told.slice(1) + '.' : ''
}
