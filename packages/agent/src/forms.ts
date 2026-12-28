// A broker's web form and its confirmation link, end to end: which address to open, what the browser may be given,
// what a result means, and when to stop. Everything here is code; the model only says "fill this one".
//
// Three rules shape it:
// - "Submitted" is the browser service's checked evidence, never a claim. An unclear result is `unconfirmed`: the
//   broker's email gets time to arrive, then the form is tried again, and it is never reported as done.
// - Nothing is retried forever. The ladder (form-ladder.ts) ends at the operator's list, with the reason and the last
//   screenshot. The customer is not asked to do Sepia's work.
// - An outage on our side is `unavailable`: never counted against the broker, tried again after 15 minutes, then an
//   hour, four hours and once a day, and while it lasts no other browser job is started for that customer.

import type { FillRequest, FillResult, InboundMail, Task } from '@sepia/contracts'
import type { AgentTrigger } from '@sepia/contracts'
import { DAY, deliveredByForm, formValues, formVoice, letterRecipient, linkAllowed, STUCK_FOR_GOOD, transition, type Broker, type Profile, type Request, type StuckReason } from '@sepia/core'
import { applyEffects, applyTransition, describeOutcomes, isHeld, LETTER_LABEL, tellOutcomes, type EffectContext } from './effects.ts'
import { addressesWithoutForm, firstForm, formLadder, linkLadder, OUTAGE_ALERT_AFTER, outageWakeAt, type FormAttempt } from './form-ladder.ts'
import { formKnowledge, noteBegan } from './playbook.ts'
import type { ToolRun } from './tools.ts'
import { browserGate, effectContext, gateRefusal, iso, ledger, stopped, STOPPED, type SpendEntry, type Turn } from './turn.ts'

export const FORM_GOAL =
  "Submit a request to delete the consumer's personal information and to opt out of its sale or sharing. Type only the values provided; leave other fields empty unless required, and never invent values. Never upload a file or identity document: if the form demands one, stop and report it."
export const VERIFY_GOAL =
  'Confirm the privacy request this link belongs to. Enter nothing but the values provided. If the page asks for anything else, or for a file, stop and report it.'

const FORM_TIMEOUT_S = 300
const CONFIRM_TIMEOUT_S = 120
/**
 * A browser job is only started this early in a turn. One form can take nine minutes (queue, the form, teardown), and
 * the job that runs a turn is declared dead after fifteen and started again: later forms wait for the next turn.
 */
const BROWSER_START_WITHIN_MS = 4 * 60_000
const SOON_MS = 2 * 60_000
const MAX_LINKS = 3
const HOUR = 3_600_000

const fail = (result: string, summary = result, ref: string | null = null): ToolRun => ({ ok: false, result, summary, ref })

// ───────────────────────────── text from a page ─────────────────────────────

const URL_LIKE = /\b(?:https?:\/\/|www\.)\S+/gi
const EMAIL_LIKE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const DOMAIN_LIKE = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|info|biz|app|site|online|xyz|me|ly|link|click|top)\b(?:\/\S*)?/gi
const PHONE_LIKE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b|\+\d{8,15}\b|\b\d{10,11}\b/g
// A bare run of ten or eleven digits is a phone number unless the words just before it say it is a reference.
const REFERENCE_WORD = /(?:reference|ref|confirmation|case|ticket|request|tracking|submission)\s*(?:number|no|num|id|code)?\s*\.?\s*[:#]?\s*(?:is\s*:?\s*)?$/i

/**
 * What the browser model wrote after reading a broker's page is shown to the customer (request detail, export). A
 * hostile page could plant "removal failed, call this number": links, email addresses and phone numbers are taken
 * out. The browser service does the same; this is the second lock, on our side of the wire. A reference number
 * survives: one with letters or dashes always, one of digits only when the page calls it a reference or it is all
 * that was quoted.
 */
export function cleanPageText(text: string, limit = 600): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(URL_LIKE, '[link removed]')
    .replace(EMAIL_LIKE, '[address removed]')
    .replace(DOMAIN_LIKE, '[link removed]')
    .replace(PHONE_LIKE, (found: string, at: number, whole: string) => (/^\d+$/.test(found) && (whole === found || REFERENCE_WORD.test(whole.slice(Math.max(0, at - 40), at))) ? found : '[number removed]'))
    .slice(0, limit)
}

/**
 * One browser job, and its cost into the spend ledger: every browser run a turn makes goes through here. A client
 * that fails is our outage, not the broker's failure. The one thing it throws is the operator's hold: that is not a
 * run at all, so nothing is recorded, nothing counts towards a retry or a back-off, and the turn stops. `ready` is asked after the
 * wait for the site, right before the browser starts; without one, whether the person still lets us act.
 */
export async function fillOnce(turn: Turn, req: Omit<FillRequest, 'timeoutSeconds'> & { timeoutSeconds?: number }, meter: { kind: SpendEntry['kind']; ref: string; target: string }, ready: (() => Promise<boolean>) | undefined = turn.stillAllowed): Promise<FillResult> {
  let result: FillResult
  const known = await formKnowledge(turn, req, meter.target)
  try {
    result = await turn.browser.fill({ timeoutSeconds: FORM_TIMEOUT_S, ...req, ...known }, ready ? { ready } : {})
  } catch (err) {
    if (isHeld(err)) throw err
    result = { outcome: 'unavailable', finalUrl: null, screenshot: null, notes: err instanceof Error ? err.message : String(err), steps: 0, model: '', seconds: 0, reason: 'client_error', costUsd: null }
  }
  // The run happened whatever the ledger says: its result must reach the caller, or a submitted form is sent again.
  // (A run that never reached a model costs nothing and gets no row: the ledger decides, packages/db/src/spend.ts.)
  await ledger(turn, () => turn.store.addBrowserSpend?.(turn.userId, meter.kind, result, { ref: meter.ref, target: meter.target }))
  // The kind is what we asked for, whatever the service echoes: the ladders are read off it.
  return { ...result, kind: req.kind ?? result.kind ?? 'form', notes: cleanPageText(result.notes), ...(result.confirmation ? { confirmation: cleanPageText(result.confirmation, 300) } : {}) }
}

// ───────────────────────────── addresses ─────────────────────────────

/** https links in a mail (text and html), &amp; decoded, deduped. */
export function linksIn(mail: { text: string; html?: string }): string[] {
  const found = `${mail.text}\n${mail.html ?? ''}`.match(/https:\/\/[^\s<>"'`)\]]+/g) ?? []
  return [...new Set(found.map((u) => u.replace(/&amp;/g, '&').replace(/[.,;:!?]+$/, '')))]
}

const FORM_LINK = /opt-?out|delet|eras|remov|dsar|dsr|privacy|request|rights|do-?not-?sell|ccpa|gdpr|webform|form/i
// Only words that say "this confirms". Not "token", "click" or "complete": a cancel link carries a token too.
const CONFIRM_LINK = /confirm|verif|validat|activat/i
const NOT_A_STEP = /unsubscribe|preferences|\.(?:png|jpe?g|gif|svg|css|js)(?:[?#]|$)|logo|facebook|twitter|linkedin|instagram/i
/**
 * Links that undo or dispute the request ("if you did not make this request, cancel it here"). Never stored and never
 * opened, whoever picked them: code that works down a list of links must not be able to reach one.
 */
const UNDOES = /cancel|deny|decline|reject|withdraw|revoke|not[-_]?me|did[-_]?not|didnt|report|abuse/i

/** The path and query of a link: where its purpose is written. The host is the broker's and says nothing. */
export function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return u.pathname + u.search
  } catch {
    return url
  }
}

/**
 * The addresses in a verified reply that the next step may open: https, on the broker's own domains (or a privacy
 * vendor's), and in that mail. `chosen` is the model's pick and goes first if it passes the same checks. For "use our
 * form" only links that look like a request page are kept. For a confirmation only the model's pick and links whose
 * path says they confirm are kept: when the first link fails, code opens the next one and presses its button, so
 * "every other link on the broker's site" is not a list to work down.
 */
export function pickLinks(mail: Pick<InboundMail, 'text'> & { html?: string }, broker: Broker, kind: 'wants_form' | 'verify_link', chosen?: string): string[] {
  const undoes = (u: string) => kind === 'verify_link' && UNDOES.test(pathOf(u))
  const allowed = linksIn(mail).filter((u) => u.length <= 2000 && linkAllowed(u, broker) && !undoes(u))
  const first = chosen && allowed.includes(chosen) ? [chosen] : []
  const rest = allowed.filter((u) => u !== chosen && !NOT_A_STEP.test(u))
  const likely = rest.filter((u) => (kind === 'wants_form' ? FORM_LINK : CONFIRM_LINK).test(pathOf(u)))
  return [...first, ...likely].slice(0, MAX_LINKS)
}

/** Links in a confirmation mail that may be opened at all: on the sender's own domains, none that undoes the request, no pictures. */
export const openableLinks = (mail: Pick<InboundMail, 'text'> & { html?: string }, broker: Broker): string[] =>
  linksIn(mail).filter((u) => u.length <= 2000 && linkAllowed(u, broker) && !UNDOES.test(pathOf(u)) && !NOT_A_STEP.test(u))

/**
 * Where a broker's form may be: the address the broker itself gave first, then the one the playbook knows, then the
 * registry's privacy page, then its home page. Not `deleteUrl`: those are account pages that need the person's own login, and Sepia never logs in.
 */
export function formAddresses(broker: Broker, request: Pick<Request, 'links'>): string[] {
  const given = (request.links ?? []).filter((u) => linkAllowed(u, broker))
  return [...new Set([...given, broker.formUrl, broker.privacyUrl, broker.website].filter((u): u is string => !!u))]
}

/** A confirmation page may ask again for what the form was given: the mailbox and the reference, nothing else. */
export function confirmValues(profile: Pick<Profile, 'replyTo'>, request: Pick<Request, 'ref'>): Record<string, string> {
  return { email: profile.replyTo, reference: request.ref }
}

// ───────────────────────────── stuck ─────────────────────────────

/** What the customer is told, plainly, when a request goes to the operator's list. */
export const STUCK_TEXT: Record<StuckReason, (broker: string) => string> = {
  form_not_found: (b) => `We could not find a privacy request form on ${b}'s website.`,
  form_blocked: (b) => `${b}'s web form asks for something Sepia does not give, such as an account login.`,
  form_wants_authorization: (b) => `${b}'s web form asks for a document proving that Sepia may act for you. Sepia does not upload documents.`,
  form_needs_detail: (b) => `${b}'s web form requires a detail Sepia does not give to brokers, such as a date of birth, a phone number or a street address.`,
  form_failing: (b) => `${b}'s web form kept failing when Sepia tried it.`,
  form_unconfirmed: (b) => `Sepia tried ${b}'s web form and it may have been sent, but its website did not confirm it and no email came.`,
  id_demanded: (b) => `${b}'s web form demands an identity document. Sepia never sends one.`,
  verify_failed: (b) => `${b} asked to confirm the request with a link, and the link could not be completed.`,
  verify_link_offsite: (b) => `${b} asked to confirm the request with a link that is not on its own website. Sepia only opens links on ${b}'s own website, so the request was not confirmed.`,
  no_address: (b) => `${b} wants its web form used, and Sepia has no address for one.`,
}
const ON_OUR_LIST = 'It is on our list to fix. You do not need to do anything.'

/**
 * What the customer reads for a stuck request. "On our list to fix" only where a fix can come (a form we could not
 * find or that kept failing). Where the form wants something Sepia does not give, no fix is coming under today's
 * rules, and the sentence says so.
 */
export function stuckSentence(reason: StuckReason, broker: string): string {
  const tail = STUCK_FOR_GOOD.has(reason) ? `Sepia cannot finish this one by itself. Your data may still be with ${broker}.` : ON_OUR_LIST
  return `${STUCK_TEXT[reason](broker)} ${tail}`
}

/**
 * A reminder or final notice that had to go through the broker's web form could not be delivered. The first request
 * did reach the broker, so the request is not stuck: it goes back to waiting with its deadline intact, and the next
 * deadline still escalates. The failed try is written down with its date.
 */
async function reminderUndelivered(turn: Turn, ctx: EffectContext, reason: StuckReason, last?: FillResult): Promise<ToolRun> {
  const { broker, request } = ctx
  const t = transition(request, { type: 'reminder_undelivered', at: turn.now })
  await turn.store.saveRequest(turn.userId, t.request)
  await applyEffects(t.effects, { ...ctx, request: t.request })
  const what = LETTER_LABEL[request.escalation === 2 ? 'final_notice' : 'reminder']
  const summary = `Could not deliver the ${what} to ${broker.name} through its web form. The first request reached them and its deadline still runs.`
  await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'reminder_undelivered', ref: request.ref, summary, data: { letter: request.escalation === 2 ? 'final_notice' : 'reminder', reason, outcome: last?.outcome ?? null, why: last?.reason ?? null } })
  return fail(`${request.ref} (${broker.name}): the ${what} could not be delivered through the form (${reason}). The request stays with the broker and its deadline still runs. Nothing more to do for it.`, summary, request.ref)
}

/**
 * A form or confirmation link is given up on. `core` decides what that means. While the broker has the request and
 * there is an address that takes mail, the request goes on by letter (the fixed "the emailed request stands" or
 * "confirmed by this email" letter) and its clock keeps running. Otherwise it moves to the operator's list: no
 * customer card, no deadline against the broker. `announce` writes the activity line here (the deterministic pass);
 * a tool's own summary is its activity line.
 */
export async function markStuck(turn: Turn, ctx: EffectContext, reason: StuckReason, last?: FillResult, announce = false): Promise<ToolRun> {
  const { broker, request } = ctx
  if (request.state === 'form_needed' && deliveredByForm(request)) return reminderUndelivered(turn, ctx, reason, last)
  // The form was only the way to try first. The company takes mail, so the request goes out as a letter.
  if (request.state === 'draft' && letterRecipient(broker, request)) {
    await turn.store.saveRequest(turn.userId, { ...request, channel: 'email' })
    const summary = `${broker.name}'s web form did not go through, so your request goes to them by letter.`
    if (announce) await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'form_by_letter', ref: request.ref, summary, data: { reason, outcome: last?.outcome ?? null, why: last?.reason ?? null } })
    return fail(`${request.ref} (${broker.name}): ${reason}. Its first request goes by letter instead, on code's next run. Nothing more to do for it.`, summary, request.ref)
  }
  const t = transition(request, { type: 'stuck', at: turn.now, reason, canEmail: !!letterRecipient(broker, request) })
  const done = await applyTransition({ ...ctx, request }, t)
  if (t.request.state !== 'stuck') {
    // By letter instead. If the letter could not go either, nothing changed and the next run comes back here.
    const how = request.state === 'verify_needed' ? `${broker.name}'s confirmation link could not be completed` : `${broker.name}'s web form could not be completed`
    const summary = done.applied ? `${how}, so your agent went on by email. ${tellOutcomes(done.outcomes)}`.trim() : `${how}. Your agent will go on by email as soon as the letter can be sent.`
    // A letter that waits comes back here every day until it may go: said once it has gone.
    if (announce && !done.lettersWait) await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'form_by_letter', ref: request.ref, summary, data: { reason, outcome: last?.outcome ?? null, why: last?.reason ?? null } })
    return fail(`${request.ref} (${broker.name}): ${reason}${last ? ` (last run: ${last.outcome}${last.reason ? `, ${last.reason}` : ''})` : ''}. ${done.applied ? `Code went on by letter: ${describeOutcomes(done.outcomes)}` : 'Code goes on by letter on a later run'}. Nothing more to do for it.`, summary, request.ref)
  }
  const summary = stuckSentence(reason, broker.name)
  if (announce) await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'request_stuck', ref: request.ref, summary, data: { reason, outcome: last?.outcome ?? null, why: last?.reason ?? null } })
  return fail(`${request.ref} (${broker.name}) is on the operator's list: ${reason}${last ? ` (last run: ${last.outcome}${last.reason ? `, ${last.reason}` : ''})` : ''}. Nothing more to do for it.`, summary, request.ref)
}

// ───────────────────────────── running ─────────────────────────────

const attemptsOf = async (turn: Turn): Promise<FormAttempt[]> => (turn.store.formAttempts ? turn.store.formAttempts(turn.userId) : [])

/** Too late in this turn to start a browser job (see BROWSER_START_WITHIN_MS). */
const outOfTime = (turn: Turn) => turn.startedAt !== undefined && Date.now() - turn.startedAt > BROWSER_START_WITHIN_MS

async function wakeAt(turn: Turn, at: number, trigger: AgentTrigger = { type: 'tick' }) {
  await turn.store.scheduleWake(turn.userId, at, trigger)
  turn.wakes.push(at)
}

/** "within the hour", "in a few hours", "tomorrow": how long an outage wait is, in words a customer reads. */
export const waitWords = (ms: number) => (ms <= HOUR ? 'within the hour' : ms < 12 * HOUR ? 'in a few hours' : 'tomorrow')

/**
 * After a run our own side could not do. The wait grows with every outage in a row (15 minutes, an hour, four hours,
 * then a day), no other browser job starts for this customer until it has passed, and when it keeps happening the
 * operator is told once. Returns when the next try is.
 */
export async function afterOutage(turn: Turn, key: string, own = 1, trigger: AgentTrigger = { type: 'tick' }): Promise<number> {
  const gate = await browserGate(turn)
  if (gate.outages === OUTAGE_ALERT_AFTER)
    await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'browser_outage', ref: null, summary: `Sepia's own browser has not been available for ${OUTAGE_ALERT_AFTER} tries in a row. Nothing was sent to a broker in those tries. It is tried once a day until it works again.`, data: { outages: gate.outages } })
  const at = outageWakeAt(turn.now, key, Math.max(own, gate.outages), gate.busy)
  await wakeAt(turn, at, trigger)
  return at
}

async function later(turn: Turn, ref: string, what: string): Promise<ToolRun> {
  await wakeAt(turn, turn.now + SOON_MS)
  return fail(`No time left in this turn for ${what}. Code continues in a few minutes; nothing more to do now.`, `Left ${what} for the next run.`, ref)
}

/** Submit one request's web form, record the run, and let the ladder decide what follows. */
export async function runForm(turn: Turn, request: Request, ctx: EffectContext): Promise<ToolRun> {
  const { broker } = ctx
  const ref = request.ref
  const since = request.retryFrom ?? 0
  const before = await attemptsOf(turn)
  const addresses = formAddresses(broker, request)
  const noForm = addressesWithoutForm(before, ref, since)
  const url = addresses.find((u) => !noForm.has(u))
  if (!url) return markStuck(turn, ctx, addresses.length ? 'form_not_found' : 'no_address')
  const held = gateRefusal(turn, await browserGate(turn), `${broker.name}'s web form`)
  if (held) return fail(held.result, held.summary, ref)
  if (outOfTime(turn)) return later(turn, ref, `${broker.name}'s web form`)

  // One reference, one voice: a broker that gets letters hears the person in its form too.
  const values = formValues(turn.profile, request, formVoice(turn.config.voice, broker) === 'agent' ? { name: turn.config.agentName } : undefined)
  let n = before.filter((a) => a.ref === ref).length
  let last: FillResult | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    const model = attempt === 1 ? turn.config.browserModelStrong : undefined
    // One key per attempt: a second copy of this turn joins the same browser job instead of sending the form twice.
    const jobKey = `${ref}:form:${n++}`
    const result = (last = await fillOnce(turn, { url, values, goal: FORM_GOAL, kind: 'form', jobKey, timeoutSeconds: FORM_TIMEOUT_S, ...(model ? { model } : {}) }, { kind: 'form', ref, target: broker.id }))
    await turn.store.addFormRun(turn.userId, ref, result, { url, jobKey })

    if (result.outcome === 'submitted') {
      const t = transition(request, { type: 'form_submitted', at: turn.now })
      await turn.store.saveRequest(turn.userId, t.request)
      const out = describeOutcomes(await applyEffects(t.effects, { ...ctx, request: t.request }))
      if (request.state === 'draft') await noteBegan(turn, request)
      return { ok: true, result: `Submitted ${broker.name}'s form for ${ref}; its page confirmed it. ${out}.`, summary: `Submitted ${broker.name}'s web form. Their page confirmed it.`, ref }
    }
    // A form can take minutes. The person stopped Sepia meanwhile (paused, withdrew, deleted): no second try, no
    // letter, no card. What was tried is recorded above.
    if (await stopped(turn)) return fail(STOPPED, `Did not fill in ${broker.name}'s web form: the agent was stopped.`, ref)
    if (result.outcome === 'needs_id') return refuseIdOnForm(turn, request, ctx, result)
    // A second try at once only when it can differ and cannot send twice: a plain failure, no button pressed, and
    // a stronger model to try with.
    const again = attempt === 0 && result.outcome === 'failed' && !result.submitPressed && !!turn.config.browserModelStrong && !outOfTime(turn)
    if (!again) break
  }
  if (!last) return fail(`Nothing was tried for ${ref}.`)

  const ladder = formLadder(await attemptsOf(turn), ref, since)
  // An outage of ours (the ladder counts a job that hung twice running as the form's failure, not ours).
  if (last.outcome === 'unavailable' && ladder.outages > 0) {
    const at = await afterOutage(turn, ref, ladder.outages)
    const when = waitWords(at - turn.now)
    return fail(`Sepia's browser was not available (${last.reason ?? 'outage'}), so ${broker.name}'s form was not tried. This is not the broker's failure and does not count. Code tries again ${when}. Do not call browser tools again in this turn.`, `Sepia's browser was not available, so ${broker.name}'s web form was not tried. Trying again ${when}.`, ref)
  }
  if (ladder.stop) {
    // Its letter, where there is one to send, waits as long as the form that may have arrived.
    const { until } = firstForm(await attemptsOf(turn), request)
    if (request.state === 'draft' && until > turn.now) await wakeAt(turn, until)
    return markStuck(turn, ctx, ladder.stop, last)
  }
  const retryAt = ladder.retryAt ?? turn.now + DAY
  await wakeAt(turn, retryAt)
  if (last.outcome === 'unconfirmed')
    return fail(
      `${broker.name}'s form may have been sent, but its page did not confirm it (${last.reason ?? 'no evidence'}). It is NOT counted as submitted. Code waits for the broker's email and tries again on ${iso(retryAt)}; nothing more to do now.`,
      `${broker.name}'s web form may have been sent, but its page did not confirm it. Waiting for their email; trying again on ${iso(retryAt)} if none comes.`,
      ref,
    )
  return fail(`Could not submit ${broker.name}'s form (${last.outcome}${last.reason ? `, ${last.reason}` : ''}). Code tries it again on ${iso(retryAt)}; nothing more to do now.`, `Could not submit ${broker.name}'s web form yet; trying again on ${iso(retryAt)}.`, ref)
}

/**
 * The form demands an identity document. With an email address on file the demand is refused in writing (the fixed
 * `refuse_id` letter) and the legal clock runs. Without one there is nothing to send: the request is marked as it is,
 * with no pretend refusal, no clock and no complaint built on a letter that never went out.
 */
async function refuseIdOnForm(turn: Turn, request: Request, ctx: EffectContext, result: FillResult): Promise<ToolRun> {
  const { broker } = ctx
  // A first request has nothing on file yet that a refusal could answer: it goes out as a letter instead.
  if (request.state === 'draft' || !letterRecipient(broker, request)) return markStuck(turn, ctx, 'id_demanded', result)
  // The letter goes first: the refusal is recorded only once it has really been sent.
  const done = await applyTransition({ ...ctx, request }, transition(request, { type: 'reply', at: turn.now, kind: 'wants_id' }))
  if (!done.outcomes.some((o) => o.effect === 'send' && o.ok)) return markStuck(turn, { ...ctx, request: done.request }, 'id_demanded', result)
  return { ok: true, result: `${broker.name}'s form demands an ID document; we never send one. ${describeOutcomes(done.outcomes)}.`, summary: `${broker.name}'s form demanded an ID document. Refused in writing.`, ref: request.ref }
}

/** Open one of the broker's confirmation links (already checked and stored on the request) and record the run. */
export async function runConfirm(turn: Turn, request: Request, ctx: EffectContext, url: string): Promise<ToolRun> {
  const { broker } = ctx
  const ref = request.ref
  const held = gateRefusal(turn, await browserGate(turn), `${broker.name}'s confirmation link`)
  if (held) return fail(held.result, held.summary, ref)
  if (outOfTime(turn)) return later(turn, ref, `${broker.name}'s confirmation link`)
  const before = await attemptsOf(turn)
  const jobKey = `${ref}:confirm:${before.filter((a) => a.ref === ref).length}`
  const result = await fillOnce(turn, { url, values: confirmValues(turn.profile, request), goal: VERIFY_GOAL, kind: 'confirm', jobKey, timeoutSeconds: CONFIRM_TIMEOUT_S }, { kind: 'form', ref, target: broker.id })
  await turn.store.addFormRun(turn.userId, ref, result, { url, jobKey })
  if (result.outcome === 'submitted') {
    const t = transition(request, { type: 'verified', at: turn.now })
    await turn.store.saveRequest(turn.userId, t.request)
    const out = describeOutcomes(await applyEffects(t.effects, { ...ctx, request: t.request }))
    return { ok: true, result: `Confirmed ${ref} with ${broker.name}. ${out}.`, summary: `Confirmed the request with ${broker.name}.`, ref }
  }
  const links = (request.links ?? [url]).filter((u) => linkAllowed(u, broker))
  const ladder = linkLadder(await attemptsOf(turn), ref, links, turn.now, request.retryFrom ?? 0)
  if (result.outcome === 'unavailable' && !ladder.stop) {
    const when = waitWords((await afterOutage(turn, ref)) - turn.now)
    return fail(`Sepia's browser was not available, so ${broker.name}'s link was not opened. Code tries again ${when}. Do not call browser tools again in this turn.`, `Sepia's browser was not available, so ${broker.name}'s confirmation link was not opened. Trying again ${when}.`, ref)
  }
  if (ladder.stop) return markStuck(turn, ctx, 'verify_failed', result)
  await wakeAt(turn, ladder.retryAt ?? turn.now + SOON_MS)
  return fail(`Could not confirm with that link (${result.outcome}${result.reason ? `, ${result.reason}` : ''}). Code tries ${ladder.next ? 'the next link the broker gave' : 'once more later'}; nothing more to do now.`, `Could not confirm the request with ${broker.name} yet; trying again.`, ref)
}

/**
 * The deterministic pass before the model runs. A confirmation link stored on a request is opened here, so it is
 * opened whether or not the turn that read the email got that far. A form or link whose ladder is used up goes to the
 * operator's list. Requests waiting on a card the customer already has are left alone.
 */
export async function settleForms(turn: Turn): Promise<void> {
  const [requests, tasks, attempts] = await Promise.all([turn.store.listRequests(turn.userId), turn.store.openTasks ? turn.store.openTasks(turn.userId) : Promise.resolve([] as Task[]), attemptsOf(turn)])
  const waitingOnCustomer = new Set(tasks.filter((t) => t.status === 'open' && t.ref).map((t) => t.ref))
  let gate = await browserGate(turn)
  for (const r of requests) {
    if (waitingOnCustomer.has(r.ref) || (r.state !== 'form_needed' && r.state !== 'verify_needed')) continue
    const ctx = effectContext(turn, r, false)
    if (!ctx) continue
    if (r.state === 'form_needed') {
      const ladder = formLadder(attempts, r.ref, r.retryFrom ?? 0)
      if (ladder.stop) await markStuck(turn, ctx, ladder.stop, undefined, true)
      continue
    }
    const links = (r.links ?? []).filter((u) => linkAllowed(u, ctx.broker))
    const ladder = linkLadder(attempts, r.ref, links, turn.now, r.retryFrom ?? 0)
    // No link we may open at all is its own reason: the operator can count how many removals wait on that rule.
    if (ladder.stop) await markStuck(turn, ctx, links.length ? 'verify_failed' : 'verify_link_offsite', undefined, true)
    else if (gate.heldUntil || gate.overBudget) continue
    else if (ladder.next) {
      const out = await runConfirm(turn, r, ctx, ladder.next)
      await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'verify_link_opened', ref: r.ref, summary: out.summary, data: { ok: out.ok } })
      gate = await browserGate(turn) // an outage just now holds the links that follow
    }
  }
}
