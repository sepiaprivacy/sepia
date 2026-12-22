// The deterministic executor of `core` transition effects. No model is involved: `core.transition()` decides what has
// to happen, this does it. Letters come only from `core.letter()`.

import type { MailDriver, Store, Task } from '@sepia/contracts'
import { letter, transition, type Broker, type Effect, type LetterKind, type Request } from '@sepia/core'

export type AgentProfile = NonNullable<Awaited<ReturnType<Store['getProfile']>>>

export interface EffectContext {
  userId: string
  store: Store
  mail: MailDriver
  profile: AgentProfile
  broker: Broker
  /** The request as it is after the transition that produced the effects (already saved). */
  request: Request
  /**
   * The request as it was before that transition. If the operator's hold refuses a letter, this is saved back, so the
   * same step (the reminder, the final notice, the answer to a reply) is due again once the hold is cleared.
   */
  before?: Request
  now: number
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
  note: string
}

export const LETTER_LABEL: Record<LetterKind, string> = {
  request: 'deletion request',
  reminder: 'reminder',
  final_notice: 'final notice',
  refuse_id: 'reply refusing to send ID',
  more_info: 'reply with the details we can share',
  refusal_response: 'reply contesting the refusal',
  deletion_followup: 'follow-up asking for deletion',
}

const TASK_TEXT: Record<'unclear_reply' | 'complaint' | 'form_blocked', (b: Broker) => { title: string; options: string[] }> = {
  unclear_reply: (b) => ({ title: `${b.name} sent a reply that needs you`, options: ['I dealt with it', 'Skip this broker'] }),
  complaint: (b) => ({ title: `${b.name} did not comply: a complaint is ready`, options: ['File the complaint', 'Not now'] }),
  form_blocked: (b) => ({ title: `${b.name}'s web form needs you`, options: ['I submitted it myself', 'Skip this broker'] }),
}

/** The Message-ID of the first letter we sent for this request, so follow-ups thread under it. */
async function threadOf(ctx: EffectContext): Promise<string | undefined> {
  const sent = await ctx.store.sentMessageIds(ctx.userId)
  for (const [messageId, ref] of sent) if (ref === ctx.request.ref) return messageId
  return undefined
}

/** Builds a letter with `core.letter()`, sends it from the customer's mailbox and stores it. */
export async function sendLetter(ctx: EffectContext, kind: LetterKind): Promise<{ messageId: string }> {
  const l = letter({ kind, profile: ctx.profile, broker: ctx.broker, request: ctx.request, now: ctx.now })
  const thread = kind === 'request' ? undefined : await threadOf(ctx)
  const mail = { from: l.from, to: l.to, subject: l.subject, text: l.body, ...(thread ? { inReplyTo: thread, references: [thread] } : {}) }
  const { messageId } = await ctx.mail.send(mail)
  await ctx.store.addMessage(ctx.userId, { ref: ctx.request.ref, direction: 'out', mail, messageId })
  return { messageId }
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

/** The broker's address does not accept mail: its web form next, or nothing left to try. */
export function brokerHasForm(broker: Broker): boolean {
  return !!(broker.privacyUrl ?? broker.website)
}

/**
 * The letter to the broker bounced for good (a hard bounce reported by the provider, or a send refused because the
 * address is dead): `core.transition()` moves the request to its web form, or closes it as bounced. Returns null when
 * nothing changed (already closed, or already waiting for the form).
 */
export async function bounceRequest(ctx: EffectContext, detail: string): Promise<EffectOutcome[] | null> {
  const { store, userId, broker, request } = ctx
  if (request.state === 'form_needed') return null
  const t = transition(request, { type: 'bounced', at: ctx.now, hasForm: brokerHasForm(broker) })
  if (t.request === request) return null
  await store.saveRequest(userId, t.request)
  const next = t.request.state === 'form_needed' ? 'Trying their web form instead.' : 'There is no other way to reach them, so the request is closed.'
  await store.addEvent(userId, { actor: 'system', kind: 'letter_bounced', ref: request.ref, summary: `${broker.name}'s email address does not accept mail. ${next}`, data: { detail } })
  return applyEffects(t.effects, { ...ctx, request: t.request })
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
        // No email address: the reminder or final notice is the same request through the broker's web form again.
        if (!broker.email && (effect.letter === 'reminder' || effect.letter === 'final_notice')) {
          await store.saveRequest(userId, { ...request, state: 'form_needed' })
          if (!ctx.agentRunning) await wake(ctx.now)
          outcomes.push({ effect: 'send', ok: true, note: `${broker.name} takes no email: sending the ${label} through its web form` })
          break
        }
        try {
          await sendLetter(ctx, effect.letter)
          await store.addEvent(userId, { actor: 'system', kind: 'letter_sent', ref, summary: `Sent a ${label} to ${broker.name}.`, data: { letter: effect.letter } })
          outcomes.push({ effect: 'send', ok: true, note: `sent ${label}` })
        } catch (err) {
          if (isHeld(err)) {
            // Not a failure. The request goes back to where it was and the turn stops (the runner rethrows this).
            if (ctx.before) await store.saveRequest(userId, ctx.before)
            throw err
          }
          const reason = err instanceof Error ? err.message : String(err)
          await store.addEvent(userId, { actor: 'system', kind: 'letter_failed', ref, summary: `Could not send a ${label} to ${broker.name}: ${reason}`, data: { letter: effect.letter } })
          outcomes.push({ effect: 'send', ok: false, note: `could not send ${label}: ${reason}` })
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
        outcomes.push({ effect: 'cancel_schedule', ok: true, note: 'pending timers become no-ops' })
        break
      case 'form':
        if (!ctx.agentRunning) await wake(ctx.now)
        outcomes.push({ effect: 'form', ok: true, note: ctx.agentRunning ? `form needed: call fill_form("${ref}")` : 'form needed: agent woken to fill it' })
        break
      case 'verify':
        await store.addEvent(userId, { actor: 'system', kind: 'verify_needed', ref, summary: `${broker.name} asked to confirm the request.` })
        outcomes.push({ effect: 'verify', ok: true, note: `confirmation needed: open the broker's link with open_verification_link("${ref}", url)` })
        break
      case 'task': {
        const text = TASK_TEXT[effect.kind](broker)
        const kind: Task['kind'] = effect.kind
        await store.addTask(userId, { ref, kind, title: text.title, body: effect.note, options: text.options })
        outcomes.push({ effect: 'task', ok: true, note: `asked the customer: ${text.title}` })
        break
      }
    }
  }
  return outcomes
}

export function describeOutcomes(outcomes: readonly EffectOutcome[]): string {
  return outcomes.filter((o) => o.effect !== 'cancel_schedule').map((o) => (o.ok ? o.note : `FAILED: ${o.note}`)).join('; ')
}
