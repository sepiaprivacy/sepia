import { law } from './laws.ts'
import { CLOSED, CLOSING_KINDS, type Effect, type Event, type ReplyKind, type Request } from './types.ts'

export const DAY = 86_400_000
/** Days a broker gets after a reminder, and after a final notice, before we escalate again. */
export const REMINDER_GRACE_DAYS = 15
export const NOTICE_GRACE_DAYS = 10
/** How long a closing reply from a sender not yet approved is held before the chase goes on. */
export const HOLD_DAYS = 14
/** Confirmation links usually expire in a day or three: after this the request is confirmed by letter instead. */
export const VERIFY_DAYS = 3
/** Failed tries at a confirmation link before the request is confirmed by letter instead. */
export const VERIFY_TRIES = 3
const VERIFY_RETRY_MS = 6 * 3_600_000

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
 * The only way a request changes. Pure: same request and event, same result. Workflows, webhooks and the agent
 * produce events; this decides what they mean and what to do next.
 *
 * Every state has a way out. A request ends as deleted, no record, opted out, not a broker, bounced, skipped, no
 * answer or refused (where no law binds the broker), or with a complaint the person files. Code takes the way out by
 * itself when the time is up: a web form a broker asked for, or a confirmation link, that does not go through falls
 * back to a letter. Two states wait on someone instead, and are not ended here: `complaint_ready` waits for the
 * person to file (or skip), and a `draft` for a broker that only has a web form waits for that form to work (it was
 * never sent, so it has no deadline). docs/ARCHITECTURE.md section 4a.
 */
export function transition(current: Request, event: Event): Transition {
  const r: Request = { ...current, answered: [...current.answered], ...(current.verify ? { verify: { ...current.verify, links: [...current.verify.links] } } : {}) }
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
    if (answer('verify_link')) effects.push({ type: 'send', letter: 'confirm_by_reply' })
    keepClock(at)
  }

  /** The yearly renewed request reopens a request the broker closed by deleting, or never answered. Nothing else. */
  const renewable = r.state === 'deleted' || r.state === 'no_answer'
  if (CLOSED.has(r.state) && event.type !== 'reply' && !(event.type === 'rerequest' && renewable)) return { request: current, effects: [] }

  switch (event.type) {
    case 'sent':
    case 'form_submitted': {
      if (event.type === 'sent' && event.channel) r.channel = event.channel
      if (event.type === 'form_submitted') r.channel = 'form'
      r.sentAt ??= event.at
      r.state = 'sent'
      schedule(Math.max(r.dueAt ?? 0, event.at + l.responseDays * DAY))
      break
    }
    case 'verified':
      r.state = 'sent'
      delete r.verify
      keepClock(event.at)
      break
    case 'verify_tried': {
      if (r.state !== 'verify_needed' || !r.verify) break
      r.verify.tries += 1
      if (r.verify.tries >= VERIFY_TRIES) confirmByLetter(event.at)
      else {
        r.verify.retryAt = event.at + VERIFY_RETRY_MS
        effects.push({ type: 'schedule', at: r.verify.retryAt, wake: true })
      }
      break
    }
    case 'bounced':
      r.emailDead = true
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
      if (r.state === 'draft' || r.state === 'complaint_ready' || r.state === 'opted_out') break
      if (r.state === 'verify_needed') {
        // The link was not opened in time. The request's own deadline keeps running underneath.
        if (!r.verify || event.at >= r.verify.until) confirmByLetter(event.at)
        break
      }
      if (r.dueAt && event.at < r.dueAt) break // a stale timer
      if (r.state === 'form_needed') {
        // The web form did not go through by the deadline. Where email still works, the emailed request stands and
        // the chase goes on by letter; where the form was the only channel, there is no way left to reach them.
        if (r.emailDead || !(event.canEmail ?? r.channel === 'email')) {
          // No address that takes mail and a form that never went through: nothing is left to try. That may be our
          // browser's failure as much as theirs, so it is not a complaint: it closes as unreachable, and the
          // operator's report lists it to fix.
          close('bounced', event.at)
          break
        }
        r.state = 'answered'
        if (answer('wants_form')) {
          effects.push({ type: 'send', letter: 'form_fallback' })
          schedule(event.at + REMINDER_GRACE_DAYS * DAY)
          break
        }
        // They were already told the emailed request stands: the next step below goes by email.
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
          r.state = 'form_needed'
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
            r.verify = { links: event.links.slice(0, 8), tries: 0, until: event.at + VERIFY_DAYS * DAY }
            effects.push({ type: 'verify' }, { type: 'schedule', at: r.verify.until, wake: true })
          } else confirmByLetter(event.at) // no link on the broker's own domains that we may open
          break
        case 'unclear':
          effects.push({ type: 'task', kind: 'unclear_reply', note: 'Your agent could not tell what this reply means.' })
          break
      }
      break
    }
  }
  return { request: r, effects }
}
