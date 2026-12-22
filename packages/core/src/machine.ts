import { law } from './laws.ts'
import { CLOSED, type Effect, type Event, type Request } from './types.ts'

export const DAY = 86_400_000
/** Days a broker gets after a reminder, and after a final notice, before we escalate again. */
export const REMINDER_GRACE_DAYS = 15
export const NOTICE_GRACE_DAYS = 10

export function newRequest(ref: string, brokerId: string, jurisdiction: Request['jurisdiction'], channel: Request['channel'] = 'email'): Request {
  return { ref, brokerId, jurisdiction, channel, state: 'draft', escalation: 0, refusals: 0, answered: [], deletionChased: false }
}

export interface Transition {
  request: Request
  effects: Effect[]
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
 */
export function transition(current: Request, event: Event): Transition {
  const r: Request = { ...current, answered: [...current.answered] }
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
    effects.push({ type: 'cancel_schedule' })
  }
  /** A broker cannot restart the legal clock by stalling: keep the original deadline unless it has passed. */
  const keepClock = (at: number) => schedule(Math.max(r.dueAt ?? 0, at + REMINDER_GRACE_DAYS * DAY))
  const answer = (kind: Event & { type: 'reply' }) => {
    if (r.answered.includes(kind.kind)) return false
    r.answered.push(kind.kind)
    return true
  }

  if (CLOSED.has(r.state) && event.type !== 'reply') return { request: current, effects: [] }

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
      keepClock(event.at)
      break
    case 'stuck':
      // Ours to fix, not the broker's to answer: no deadline runs, so no reminder or complaint is built on it.
      r.state = 'stuck'
      r.stuckReason = event.reason
      delete r.dueAt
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
        effects.push({ type: 'verify' })
      } else {
        r.state = 'form_needed'
        effects.push({ type: 'form', reason: 'retry' })
      }
      break
    case 'bounced':
      if (event.hasForm) {
        r.state = 'form_needed'
        effects.push({ type: 'form', reason: 'bounced' })
      } else close('bounced', event.at)
      break
    case 'skip':
      close('skipped', event.at)
      break
    case 'deadline': {
      if (r.state === 'draft' || r.state === 'form_needed' || r.state === 'verify_needed' || r.state === 'complaint_ready' || r.state === 'opted_out' || r.state === 'stuck') break
      if (r.dueAt && event.at < r.dueAt) break // a stale timer
      if (r.escalation === 0) {
        r.escalation = 1
        effects.push({ type: 'send', letter: 'reminder' })
        schedule(event.at + REMINDER_GRACE_DAYS * DAY)
      } else if (r.escalation === 1) {
        r.escalation = 2
        effects.push({ type: 'send', letter: 'final_notice' })
        schedule(event.at + NOTICE_GRACE_DAYS * DAY)
      } else {
        r.state = 'complaint_ready'
        delete r.dueAt
        // A broker with no email address gets its reminders through its web form, and those visits can fail: say only
        // what is certain. The dated record of each try is in the request's history.
        const how = r.channel === 'form' ? 'the broker did not complete the request submitted through its web form. Sepia tried to remind it through the same form.' : 'the broker did not complete the request after a reminder and a final notice.'
        effects.push({ type: 'task', kind: 'complaint', note: `${l.regulator.name}: ${how}` })
      }
      break
    }
    case 'reply': {
      if (CLOSED.has(r.state) && event.kind !== 'deleted') break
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
            effects.push({ type: 'cancel_schedule' })
          }
          break
        case 'acknowledged':
        case 'auto_reply':
          if (r.state === 'sent') r.state = event.kind === 'acknowledged' ? 'acknowledged' : r.state
          break
        case 'wants_form':
          // "Use our form" in answer to a form we already sent is usually the broker's automatic reply to that very
          // form. It may send the form once more; after that the same answer changes nothing, or we would submit, get
          // the same reply and submit again for ever. The request stays with the broker and its clock keeps running.
          if (r.channel === 'form' && r.sentAt !== undefined && !answer(event)) break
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
          if (answer(event)) effects.push({ type: 'send', letter: 'refuse_id' })
          keepClock(event.at)
          break
        case 'wants_more_info':
          r.state = 'answered'
          if (answer(event)) effects.push({ type: 'send', letter: 'more_info' })
          keepClock(event.at)
          break
        case 'refused':
          r.refusals += 1
          if (r.refusals === 1) {
            r.state = 'answered'
            effects.push({ type: 'send', letter: 'refusal_response' })
            keepClock(event.at)
          } else {
            r.state = 'complaint_ready'
            delete r.dueAt
            effects.push({ type: 'cancel_schedule' }, { type: 'task', kind: 'complaint', note: `${l.regulator.name}: the broker refused twice.` })
          }
          break
        case 'verify_link':
          r.state = 'verify_needed'
          // Kept on the request, so the link can be opened in any later turn, not only the one that read the mail.
          if (event.links?.length) {
            r.links = [...event.links]
            r.retryFrom = event.at
          } else delete r.links // whatever was kept was for an earlier step, never this confirmation
          effects.push({ type: 'verify' })
          break
        case 'unclear':
          effects.push({ type: 'task', kind: 'unclear_reply', note: 'A reply needs a person to read it.' })
          break
      }
      break
    }
  }
  if (r.state !== 'stuck') delete r.stuckReason
  // The broker's addresses are for the step they were given for; once it is done they are spent.
  if (event.type === 'form_submitted' || event.type === 'verified' || CLOSED.has(r.state)) delete r.links
  return { request: r, effects }
}
