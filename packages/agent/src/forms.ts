// A broker's web form and its confirmation link, end to end: which address to open, what the browser may be given,
// what a result means, and when to stop. Everything here is code; the model only says "fill this one".
//
// Three rules shape it:
// - "Submitted" is the browser service's checked evidence, never a claim. An unclear result is `unconfirmed`: the
//   broker's email gets time to arrive, then the form is tried again, and it is never reported as done.
// - Nothing is retried forever. The ladder (form-ladder.ts) ends at the operator's list, with the reason and the last
//   screenshot. The customer is not asked to do Sepia's work.
// - An outage on our side is `unavailable`: tried again within the hour and never counted against the broker.

import type { FillRequest, FillResult, InboundMail, Task } from '@sepia/contracts'
import { DAY, formValues, linkAllowed, transition, type Broker, type Profile, type Request, type StuckReason } from '@sepia/core'
import { applyEffects, describeOutcomes, type EffectContext } from './effects.ts'
import { addressesWithoutForm, formLadder, linkLadder, outageWakeAt, type FormAttempt } from './form-ladder.ts'
import type { ToolRun } from './tools.ts'
import { effectContext, iso, type Turn } from './turn.ts'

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

const fail = (result: string, summary = result, ref: string | null = null): ToolRun => ({ ok: false, result, summary, ref })

// ───────────────────────────── text from a page ─────────────────────────────

const URL_LIKE = /\b(?:https?:\/\/|www\.)\S+/gi
const EMAIL_LIKE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const DOMAIN_LIKE = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|info|biz|app|site|online|xyz|me|ly|link|click|top)\b(?:\/\S*)?/gi
const PHONE_LIKE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b|\+\d{8,15}\b|\b\d{10,11}\b/g

/**
 * What the browser model wrote after reading a broker's page is shown to the customer (request detail, export). A
 * hostile page could plant "removal failed, call this number": links, email addresses and phone numbers are taken
 * out. The browser service does the same; this is the second lock, on our side of the wire.
 */
export function cleanPageText(text: string, limit = 600): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(URL_LIKE, '[link removed]')
    .replace(EMAIL_LIKE, '[address removed]')
    .replace(DOMAIN_LIKE, '[link removed]')
    .replace(PHONE_LIKE, '[number removed]')
    .slice(0, limit)
}

/** One browser job. Never throws: a client that fails is our outage, not the broker's failure. */
export async function fillOnce(turn: Turn, req: Omit<FillRequest, 'timeoutSeconds'> & { timeoutSeconds?: number }): Promise<FillResult> {
  let result: FillResult
  try {
    result = await turn.browser.fill({ timeoutSeconds: FORM_TIMEOUT_S, ...req })
  } catch (err) {
    result = { outcome: 'unavailable', finalUrl: null, screenshot: null, notes: err instanceof Error ? err.message : String(err), steps: 0, model: '', seconds: 0, reason: 'client_error', costUsd: null }
  }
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
const CONFIRM_LINK = /confirm|verif|validat|activat|token|click|complete/i
const NOT_A_STEP = /unsubscribe|preferences|\.(?:png|jpe?g|gif|svg|css|js)(?:[?#]|$)|logo|facebook|twitter|linkedin|instagram/i

/**
 * The addresses in a verified reply that the next step may open: https, on the broker's own domains (or a privacy
 * vendor's), and in that mail. `chosen` is the model's pick and goes first if it passes the same check. For "use our
 * form" only links that look like a request page are kept; for a confirmation every remaining link is a candidate.
 */
export function pickLinks(mail: Pick<InboundMail, 'text'> & { html?: string }, broker: Broker, kind: 'wants_form' | 'verify_link', chosen?: string): string[] {
  const allowed = linksIn(mail).filter((u) => u.length <= 2000 && linkAllowed(u, broker))
  const first = chosen && allowed.includes(chosen) ? [chosen] : []
  const rest = allowed.filter((u) => u !== chosen && !NOT_A_STEP.test(u))
  const likely = rest.filter((u) => (kind === 'wants_form' ? FORM_LINK : CONFIRM_LINK).test(u))
  const others = kind === 'verify_link' ? rest.filter((u) => !likely.includes(u)) : []
  return [...first, ...likely, ...others].slice(0, MAX_LINKS)
}

/**
 * Where a broker's form may be: the address the broker itself gave first, then the registry's privacy page, then its
 * home page. Not `deleteUrl`: those are account pages that need the person's own login, and Sepia never logs in.
 */
export function formAddresses(broker: Broker, request: Pick<Request, 'links'>): string[] {
  const given = (request.links ?? []).filter((u) => linkAllowed(u, broker))
  return [...new Set([...given, broker.privacyUrl, broker.website].filter((u): u is string => !!u))]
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
  form_needs_detail: (b) => `${b}'s web form requires a detail Sepia does not have for you, such as a date of birth, a phone number or a street address.`,
  form_failing: (b) => `${b}'s web form kept failing when Sepia tried it.`,
  form_unconfirmed: (b) => `Sepia sent ${b}'s web form, but its website did not confirm it and no email came.`,
  id_demanded: (b) => `${b}'s web form demands an identity document. Sepia never sends one.`,
  verify_failed: (b) => `${b} asked to confirm the request with a link, and the link could not be completed.`,
  no_address: (b) => `${b} wants its web form used, and Sepia has no address for one.`,
}
const ON_OUR_LIST = 'It is on our list to fix. You do not need to do anything.'

/**
 * Move a request to the operator's list. No customer card, no deadline against the broker. `announce` writes the
 * activity line here (the deterministic pass); a tool's own summary is its activity line.
 */
export async function markStuck(turn: Turn, ctx: EffectContext, reason: StuckReason, last?: FillResult, announce = false): Promise<ToolRun> {
  const { broker, request } = ctx
  const t = transition(request, { type: 'stuck', at: turn.now, reason })
  await turn.store.saveRequest(turn.userId, t.request)
  await applyEffects(t.effects, { ...ctx, request: t.request })
  const summary = `${STUCK_TEXT[reason](broker.name)} ${ON_OUR_LIST}`
  if (announce) await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'request_stuck', ref: request.ref, summary, data: { reason, outcome: last?.outcome ?? null, why: last?.reason ?? null } })
  return fail(`${request.ref} (${broker.name}) is on the operator's list: ${reason}${last ? ` (last run: ${last.outcome}${last.reason ? `, ${last.reason}` : ''})` : ''}. Nothing more to do for it.`, summary, request.ref)
}

// ───────────────────────────── running ─────────────────────────────

const attemptsOf = async (turn: Turn): Promise<FormAttempt[]> => (turn.store.formAttempts ? turn.store.formAttempts(turn.userId) : [])

/** Too late in this turn to start a browser job (see BROWSER_START_WITHIN_MS). */
const outOfTime = (turn: Turn) => turn.startedAt !== undefined && Date.now() - turn.startedAt > BROWSER_START_WITHIN_MS

async function wakeAt(turn: Turn, at: number) {
  await turn.store.scheduleWake(turn.userId, at, { type: 'tick' })
  turn.wakes.push(at)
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
  if (outOfTime(turn)) return later(turn, ref, `${broker.name}'s web form`)

  const values = formValues(turn.profile, request, turn.config.agentName ? { name: turn.config.agentName } : undefined)
  let n = before.filter((a) => a.ref === ref).length
  let last: FillResult | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    const model = attempt === 1 ? turn.config.browserModelStrong : undefined
    // One key per attempt: a second copy of this turn joins the same browser job instead of sending the form twice.
    const jobKey = `${ref}:form:${n++}`
    const result = (last = await fillOnce(turn, { url, values, goal: FORM_GOAL, kind: 'form', jobKey, timeoutSeconds: FORM_TIMEOUT_S, ...(model ? { model } : {}) }))
    await turn.store.addFormRun(turn.userId, ref, result, { url, jobKey })

    if (result.outcome === 'submitted') {
      const t = transition(request, { type: 'form_submitted', at: turn.now })
      await turn.store.saveRequest(turn.userId, t.request)
      const out = describeOutcomes(await applyEffects(t.effects, { ...ctx, request: t.request }))
      return { ok: true, result: `Submitted ${broker.name}'s form for ${ref}; its page confirmed it. ${out}.`, summary: `Submitted ${broker.name}'s web form. Their page confirmed it.`, ref }
    }
    if (result.outcome === 'needs_id') return refuseIdOnForm(turn, request, ctx, result)
    // A second try at once only when it can differ and cannot send twice: a plain failure, no button pressed, and
    // a stronger model to try with.
    const again = attempt === 0 && result.outcome === 'failed' && !result.submitPressed && !!turn.config.browserModelStrong && !outOfTime(turn)
    if (!again) break
  }
  if (!last) return fail(`Nothing was tried for ${ref}.`)

  if (last.outcome === 'unavailable') {
    await wakeAt(turn, outageWakeAt(turn.now, ref))
    return fail(`Sepia's browser was not available (${last.reason ?? 'outage'}), so ${broker.name}'s form was not tried. This is not the broker's failure and does not count. Code tries again within the hour.`, `Sepia's browser was not available, so ${broker.name}'s web form was not tried. Trying again within the hour.`, ref)
  }
  const ladder = formLadder(await attemptsOf(turn), ref, since)
  if (ladder.stop) return markStuck(turn, ctx, ladder.stop, last)
  const retryAt = ladder.retryAt ?? turn.now + DAY
  await wakeAt(turn, retryAt)
  if (last.outcome === 'unconfirmed')
    return fail(
      `${broker.name}'s form may have been sent, but its page did not confirm it (${last.reason ?? 'no evidence'}). It is NOT counted as submitted. Code waits for the broker's email and tries again on ${iso(retryAt)}; nothing more to do now.`,
      `Sent ${broker.name}'s web form, but its page did not confirm it. Waiting for their email; trying again on ${iso(retryAt)} if none comes.`,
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
  if (!broker.email) return markStuck(turn, ctx, 'id_demanded', result)
  const t = transition(request, { type: 'reply', at: turn.now, kind: 'wants_id' })
  await turn.store.saveRequest(turn.userId, t.request)
  const next = { ...ctx, request: t.request }
  const outcomes = await applyEffects(t.effects, next)
  if (!outcomes.some((o) => o.effect === 'send' && o.ok)) return markStuck(turn, next, 'id_demanded', result)
  return { ok: true, result: `${broker.name}'s form demands an ID document; we never send one. ${describeOutcomes(outcomes)}.`, summary: `${broker.name}'s form demanded an ID document. Refused in writing.`, ref: request.ref }
}

/** Open one of the broker's confirmation links (already checked and stored on the request) and record the run. */
export async function runConfirm(turn: Turn, request: Request, ctx: EffectContext, url: string): Promise<ToolRun> {
  const { broker } = ctx
  const ref = request.ref
  if (outOfTime(turn)) return later(turn, ref, `${broker.name}'s confirmation link`)
  const before = await attemptsOf(turn)
  const jobKey = `${ref}:confirm:${before.filter((a) => a.ref === ref).length}`
  const result = await fillOnce(turn, { url, values: confirmValues(turn.profile, request), goal: VERIFY_GOAL, kind: 'confirm', jobKey, timeoutSeconds: CONFIRM_TIMEOUT_S })
  await turn.store.addFormRun(turn.userId, ref, result, { url, jobKey })
  if (result.outcome === 'submitted') {
    const t = transition(request, { type: 'verified', at: turn.now })
    await turn.store.saveRequest(turn.userId, t.request)
    const out = describeOutcomes(await applyEffects(t.effects, { ...ctx, request: t.request }))
    return { ok: true, result: `Confirmed ${ref} with ${broker.name}. ${out}.`, summary: `Confirmed the request with ${broker.name}.`, ref }
  }
  if (result.outcome === 'unavailable') {
    await wakeAt(turn, outageWakeAt(turn.now, ref))
    return fail(`Sepia's browser was not available, so ${broker.name}'s link was not opened. Code tries again within the hour.`, `Sepia's browser was not available, so ${broker.name}'s confirmation link was not opened. Trying again within the hour.`, ref)
  }
  const links = (request.links ?? [url]).filter((u) => linkAllowed(u, broker))
  const ladder = linkLadder(await attemptsOf(turn), ref, links, turn.now, request.retryFrom ?? 0)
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
  for (const r of requests) {
    if (waitingOnCustomer.has(r.ref) || (r.state !== 'form_needed' && r.state !== 'verify_needed')) continue
    const ctx = effectContext(turn, r, false)
    if (!ctx) continue
    if (r.state === 'form_needed') {
      const ladder = formLadder(attempts, r.ref, r.retryFrom ?? 0)
      if (ladder.stop) await markStuck(turn, ctx, ladder.stop, undefined, true)
      continue
    }
    const ladder = linkLadder(attempts, r.ref, (r.links ?? []).filter((u) => linkAllowed(u, ctx.broker)), turn.now, r.retryFrom ?? 0)
    if (ladder.stop) await markStuck(turn, ctx, 'verify_failed', undefined, true)
    else if (ladder.next) {
      const out = await runConfirm(turn, r, ctx, ladder.next)
      await turn.store.addEvent(turn.userId, { actor: 'system', kind: 'verify_link_opened', ref: r.ref, summary: out.summary, data: { ok: out.ok } })
    }
  }
}
