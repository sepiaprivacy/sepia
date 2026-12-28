import { law } from './laws.ts'
import { CLOSED, CLOSING_KINDS, type Effect, type Event, type ReplyKind, type Request } from './types.ts'

export const DAY = 86_400_000
/** Days a broker gets after a reminder, and after a final notice, before we escalate again. */
export const REMINDER_GRACE_DAYS = 15
export const NOTICE_GRACE_DAYS = 10
/**
 * A closing reply from a sender not yet approved moves the deadline at least this far out, once. While the reply is
 * held the agent sends that broker nothing at all (its runner skips the deadline); this is the time the broker still
 * has once the operator has rejected the sender and the chase goes on.
 */
export const HOLD_DAYS = 14
/** Confirmation links usually expire in a day or three: after this the request is confirmed by letter instead. */
export const VERIFY_DAYS = 3

export function newRequest(ref: string, brokerId: string, jurisdiction: Request['jurisdiction'], channel: Request['channel'] = 'email'): Request {
  return { ref, brokerId, jurisdiction, channel, state: 'draft', escalation: 0, refusals: 0, answered: [], deletionChased: false }
}

export interface Transition {
  request: Request
  effects: Effect[]
}

/** True when a reply of this kind from a sender not yet approved has to wait for the operator. */
export function heldWhenProvisional(r: Request, kind: ReplyKind): boolean {
  if (CLOSING_KINDS.has(kind) || kind === 'verify_link' || kind === 'extension') return true
  // The second opt-out closes the request, the second refusal ends in a complaint: neither on an unapproved sender's word.
  return (kind === 'opted_out' && r.deletionChased) || (kind === 'refused' && r.refusals >= 1)
}

/**
 * The broker received this request through its web form and has since let a deadline pass: a reminder or final
 * notice is what is being sent now, not the first request.
 */
export function deliveredByForm(r: Pick<Request, 'channel' | 'sentAt' | 'escalation'>): boolean {
  return r.channel === 'form' && r.sentAt !== undefined && r.escalation > 0
}

/**
 * The only way a request changes. Pure: same request and event, same result. Workflows, webhooks and the agent
 * produce events; this decides what they mean and what to do next.
 *
 * Every state has a way out. A request ends as deleted, no record, opted out, not a broker, bounced, skipped, no
 * answer or refused (where no law binds the broker), or with a complaint the person files. Code takes the way out by
 * itself when the time is up: a web form a broker asked for, or a confirmation link, that does not go through falls
 * back to a letter while there is an address that takes mail. Two states wait on someone instead, and are not ended
 * here: `complaint_ready` waits for the person to file (or skip), and `stuck` waits for the operator. `stuck` is a
 * request we could not make or finish by ourselves and cannot chase by letter: a broker with no working email
 * address whose form never went through. It carries its reason, has no deadline against the broker, and the
 * operator's `retry` puts it back. docs/ARCHITECTURE.md section 4a.
 */
export function transition(current: Request, event: Event): Transition {
  const r: Request = { ...current, answered: [...current.answered], ...(current.verify ? { verify: { ...current.verify } } : {}) }
  const effects: Effect[] = []
  const l = law(r.jurisdiction)
  const schedule = (at: number) => {
    r.dueAt = at
    effects.push({ type: 'schedule', at })
  }
  const close = (state: Request['state'], at: number) => {
    r.state = state
    r.closedAt = at
    delete r.dueAt
    delete r.verify
    effects.push({ type: 'cancel_schedule' })
  }
  /** A broker cannot restart the legal clock by stalling: keep the original deadline unless it has passed. */
  const keepClock = (at: number) => schedule(Math.max(r.dueAt ?? 0, at + REMINDER_GRACE_DAYS * DAY))
  const answer = (kind: ReplyKind) => {
    if (r.answered.includes(kind)) return false
    r.answered.push(kind)
    return true
  }
  /** Ignored or refused through every step. Where a law binds the broker this goes to the regulator packet. */
  const giveUp = (reason: 'silence' | 'refused', at: number) => {
    if (!l.binding) return close(reason === 'refused' ? 'refused' : 'no_answer', at)
    r.state = 'complaint_ready'
    delete r.dueAt
    delete r.verify
    effects.push({ type: 'cancel_schedule' }, { type: 'complaint', reason })
  }
  /** The confirmation link cannot be used (none we may open, it kept failing, or it expired): confirm by letter. */
  const confirmByLetter = (at: number) => {
    r.state = 'answered'
    delete r.verify
    delete r.links
    if (answer('verify_link')) effects.push({ type: 'send', letter: 'confirm_by_reply' })
    keepClock(at)
  }
  /**
   * The web form the broker asked for could not be completed and email still reaches it. A request made by email
   * stands, and the broker is told so once. True when that letter goes out now.
   */
  const formByLetter = (): boolean => {
    r.state = 'answered'
    if (r.channel !== 'email' || !answer('wants_form')) return false
    effects.push({ type: 'send', letter: 'form_fallback' })
    return true
  }

  /** The yearly renewed request reopens a request the broker closed by deleting, or never answered. Nothing else. */
  const renewable = r.state === 'deleted' || r.state === 'no_answer'
  if (CLOSED.has(r.state) && event.type !== 'reply' && !(event.type === 'rerequest' && renewable)) return { request: current, effects: [] }

  switch (event.type) {
    case 'sent':
    case 'form_submitted': {
      if (event.type === 'sent' && event.channel) r.channel = event.channel
      // A reminder or final notice that went through the form is not a new request: the broker gets the same grace
      // it would get after that letter, not the whole response period again.
      const chased = event.type === 'form_submitted' && r.sentAt !== undefined && r.escalation > 0
      if (event.type === 'form_submitted') r.channel = 'form'
      r.sentAt ??= event.at
      r.state = 'sent'
      const days = chased ? (r.escalation === 2 ? NOTICE_GRACE_DAYS : REMINDER_GRACE_DAYS) : l.responseDays
      schedule(Math.max(r.dueAt ?? 0, event.at + days * DAY))
      break
    }
    case 'verified':
      r.state = 'sent'
      delete r.verify
      keepClock(event.at)
      break
    case 'stuck':
      // A form or a confirmation link we could not complete does not end the chase while the broker has our request
      // and there is an address that takes mail: the request goes on by letter and its clock keeps running.
      if (event.canEmail && r.sentAt !== undefined && r.state === 'verify_needed') {
        confirmByLetter(event.at)
        break
      }
      if (event.canEmail && r.sentAt !== undefined && r.state === 'form_needed') {
        formByLetter()
        keepClock(event.at)
        break
      }
      // Ours to fix, not the broker's to answer: no deadline runs, so no reminder or complaint is built on it.
      r.state = 'stuck'
      r.stuckReason = event.reason
      delete r.dueAt
      delete r.verify
      effects.push({ type: 'cancel_schedule' })
      break
    case 'reminder_undelivered':
      // The first request reached the broker and its clock is running. That our second visit to its form failed is no
      // reason to let the broker off: back to waiting, same deadline, same step, so the next deadline still escalates.
      if (!deliveredByForm(r) || r.state !== 'form_needed') break
      r.state = 'sent'
      r.retryFrom = event.at + 1 // the next notice gets its own tries; the one that just failed is not one of them
      schedule(Math.max(r.dueAt ?? 0, event.at))
      break
    case 'retry':
      // The operator fixed something (an address, the browser): the step that failed is due again.
      if (r.state !== 'stuck') break
      // A confirmation mail with no link we may open: nothing to try again until that rule changes.
      if (r.stuckReason === 'verify_link_offsite') break
      r.retryFrom = event.at
      if (r.stuckReason === 'verify_failed') {
        r.state = 'verify_needed'
        r.verify = { until: event.at + VERIFY_DAYS * DAY }
        effects.push({ type: 'verify' }, { type: 'schedule', at: r.verify.until, wake: true })
      } else {
        r.state = 'form_needed'
        effects.push({ type: 'form', reason: 'retry' })
      }
      break
    case 'bounced':
      r.emailDead = true
      if (event.address) r.deadAddress = event.address.trim().toLowerCase()
      delete r.replyTo
      delete r.replyMessageId
      if (event.hasForm) {
        // From here the web form is the only channel. It gets time to go through before the request is given up.
        r.state = 'form_needed'
        effects.push({ type: 'form', reason: 'bounced' })
        if (r.dueAt !== undefined) keepClock(event.at)
      } else close('bounced', event.at)
      break
    case 'skip':
      close('skipped', event.at)
      break
    case 'complaint_filed':
      if (r.state === 'complaint_ready') close('complaint_filed', event.at)
      break
    case 'rerequest': {
      if (!renewable) break
      // A new round of the same request: same reference and thread, a fresh clock and fresh answers.
      r.state = 'sent'
      r.escalation = 0
      r.refusals = 0
      r.answered = []
      r.deletionChased = false
      delete r.closedAt
      delete r.extendedUntil
      delete r.heldAt
      delete r.verify
      r.sentAt = event.at
      schedule(event.at + l.responseDays * DAY)
      break
    }
    case 'deadline': {
      if (r.state === 'draft' || r.state === 'complaint_ready' || r.state === 'opted_out' || r.state === 'stuck') break
      if (r.state === 'verify_needed') {
        // The link was not opened in time. The request's own deadline keeps running underneath.
        if (r.verify && event.at < r.verify.until) break
        if (event.canEmail ?? true) confirmByLetter(event.at)
        else {
          // Nowhere to write to either: it goes to the operator's list, like a link that kept failing.
          r.state = 'stuck'
          r.stuckReason = 'verify_failed'
          delete r.dueAt
          delete r.verify
          effects.push({ type: 'cancel_schedule' })
        }
        break
      }
      if (r.dueAt && event.at < r.dueAt) break // a stale timer
      if (r.state === 'form_needed') {
        // The web form did not go through by the deadline. Where the form is the only channel, the form's own tries
        // decide (the agent's ladder): they end with the request on the operator's list (`stuck`), or back with the
        // broker when it already had the request (`reminder_undelivered`). Nothing is closed or escalated here.
        if (r.emailDead || !(event.canEmail ?? r.channel === 'email')) break
        // Email still works: the chase goes on by letter, whatever our browser could not do.
        if (formByLetter()) {
          schedule(event.at + REMINDER_GRACE_DAYS * DAY)
          break
        }
        // They were already told the emailed request stands (or got the request through the form): the next step
        // below goes by email.
      }
      if (!l.binding) {
        // No law binds the broker: one polite reminder, then the request closes quietly. No notice, no complaint.
        if (r.escalation === 0) {
          r.escalation = 1
          effects.push({ type: 'send', letter: 'reminder' })
          schedule(event.at + REMINDER_GRACE_DAYS * DAY)
        } else giveUp('silence', event.at)
        break
      }
      if (r.escalation === 0) {
        r.escalation = 1
        effects.push({ type: 'send', letter: 'reminder' })
        schedule(event.at + REMINDER_GRACE_DAYS * DAY)
      } else if (r.escalation === 1) {
        r.escalation = 2
        effects.push({ type: 'send', letter: 'final_notice' })
        schedule(event.at + NOTICE_GRACE_DAYS * DAY)
      } else giveUp('silence', event.at)
      break
    }
    case 'reply': {
      if (CLOSED.has(r.state) && event.kind !== 'deleted') break
      if (event.provisional && heldWhenProvisional(r, event.kind)) {
        // Only the first hold moves the clock, so an unapproved sender cannot stall a request by writing again.
        if (r.heldAt === undefined && !CLOSED.has(r.state)) {
          r.heldAt = event.at
          if (r.dueAt !== undefined) schedule(Math.max(r.dueAt, event.at + HOLD_DAYS * DAY))
        }
        effects.push({ type: 'hold', kind: event.kind })
        break
      }
      if (event.replyTo) {
        // From now on answers go where the broker answered from, into its own thread.
        r.replyTo = event.replyTo
        if (event.messageId) r.replyMessageId = event.messageId
      }
      switch (event.kind) {
        case 'deleted':
          close('deleted', event.at)
          break
        case 'no_record':
          close('no_record', event.at)
          break
        case 'not_a_broker':
          close('not_a_broker', event.at)
          break
        case 'opted_out':
          // Opting out is not deleting. Ask once more for deletion, then accept the opt-out as the outcome.
          if (!r.deletionChased) {
            r.deletionChased = true
            r.state = 'answered'
            effects.push({ type: 'send', letter: 'deletion_followup' })
            keepClock(event.at)
          } else {
            r.state = 'opted_out'
            r.closedAt = event.at
            delete r.dueAt
            delete r.verify
            effects.push({ type: 'cancel_schedule' })
          }
          break
        case 'acknowledged':
        case 'auto_reply':
          if (r.state === 'sent') r.state = event.kind === 'acknowledged' ? 'acknowledged' : r.state
          break
        case 'extension':
          // The law lets a business take more time if it says so within the first period. Once per request, and
          // only where a law sets that time: elsewhere it is an acknowledgement.
          if (l.binding && l.extensionDays > 0 && r.extendedUntil === undefined && r.escalation === 0 && r.sentAt !== undefined && r.dueAt !== undefined) {
            r.extendedUntil = r.sentAt + (l.responseDays + l.extensionDays) * DAY
            schedule(Math.max(r.dueAt, r.extendedUntil))
          }
          if (r.state === 'sent') r.state = 'acknowledged'
          break
        case 'wants_form':
          // "Use our form" in answer to a form we already sent is usually the broker's automatic reply to that very
          // form. It may send the form once more; after that the same answer changes nothing, or we would submit, get
          // the same reply and submit again for ever. The request stays with the broker and its clock keeps running.
          if (r.channel === 'form' && r.sentAt !== undefined && !answer(event.kind)) break
          r.state = 'form_needed'
          // The address the broker pointed to, when it gave one: its form is opened there first.
          if (event.links?.length) {
            r.links = [...event.links]
            r.retryFrom = event.at
          } else if (current.state === 'verify_needed') delete r.links // those were confirmation links, not a form
          effects.push({ type: 'form', reason: 'wants_form' })
          break
        case 'wants_id':
          r.state = 'answered'
          if (answer(event.kind)) effects.push({ type: 'send', letter: 'refuse_id' })
          keepClock(event.at)
          break
        case 'wants_authorization':
          r.state = 'answered'
          if (answer(event.kind)) effects.push({ type: 'send', letter: 'authorization' })
          keepClock(event.at)
          break
        case 'wants_more_info':
          r.state = 'answered'
          if (answer(event.kind)) effects.push({ type: 'send', letter: 'more_info' })
          keepClock(event.at)
          break
        case 'refused':
          r.refusals += 1
          if (r.refusals === 1) {
            r.state = 'answered'
            effects.push({ type: 'send', letter: 'refusal_response' })
            keepClock(event.at)
          } else giveUp('refused', event.at)
          break
        case 'verify_link':
          if (event.links?.length) {
            r.state = 'verify_needed'
            // Kept on the request, so the link can be opened in any later turn, not only the one that read the mail.
            r.links = [...event.links]
            r.retryFrom = event.at
            r.verify = { until: event.at + VERIFY_DAYS * DAY }
            effects.push({ type: 'verify' }, { type: 'schedule', at: r.verify.until, wake: true })
          } else {
            delete r.links // whatever was kept was for an earlier step, never this confirmation
            confirmByLetter(event.at) // no link on the broker's own domains that we may open
          }
          break
        case 'unclear':
          effects.push({ type: 'task', kind: 'unclear_reply', note: 'Your agent could not tell what this reply means.' })
          break
      }
      break
    }
  }
  if (r.state !== 'stuck') delete r.stuckReason
  if (r.state !== 'verify_needed') delete r.verify
  // The broker's addresses are for the step they were given for; once it is done they are spent.
  if (event.type === 'form_submitted' || event.type === 'verified' || CLOSED.has(r.state)) delete r.links
  return { request: r, effects }
}
