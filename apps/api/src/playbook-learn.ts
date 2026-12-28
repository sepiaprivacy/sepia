// What cases teach the playbook, and what the strategist makes of it (docs/playbook.md).
//
// Learning hangs on the store, not on the code that works a case: whoever records a reply, a bounce, a form run, an opt-out or
// the end of a request (`teach`), the same facts are drawn from it by code, right after it is saved. No model is involved and
// nothing waits for one. It may fail without harm: the record stands, and the case goes on.

import { modelConfigured, pickLinks, readConfig, runStrategist, shortEntry, type LeadPlaybook } from '@sepia/agent'
import { getSite } from '@sepia/broker-data/people-search'
import { relatedSubject } from '@sepia/broker-data/playbook'
import { PLAYBOOK_FIELDS, type PlaybookEntry, type PlaybookEvidence, type PlaybookNoted } from '@sepia/contracts'
import { formProvider, resultOf, type Broker, type PlaybookKind, type PlaybookSubject, type ReplyKind, type Request } from '@sepia/core'
import { ProfileGoneError, type AppStore, type PlaybookStore } from '@sepia/db'
import type { CaseFile } from './case-file.ts'
import type { Logger } from './log.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

type Fact = [PlaybookKind, Record<string, unknown>]

const ANSWERS: ReadonlySet<ReplyKind> = new Set(['deleted', 'no_record', 'opted_out', 'acknowledged', 'extension'])
const NO_REPLY = /no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce/i
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname.toLowerCase() : '')
const provider = (url: string) => (URL.canParse(url) ? formProvider(url) : 'own')

/** What a reply of a broker shows, as code can tell without reading it again. The gate holds each against the message. */
export function factsOfReply(kind: ReplyKind, m: { from: string; replyTo?: string | null; text: string }, broker: Broker, request: Pick<Request, 'channel'>, toLetter = false): Fact[] {
  const facts: Fact[] = []
  // `toLetter`: it answers a letter of ours, also where the request began with the form.
  const byLetter = request.channel === 'email' || toLetter
  if (ANSWERS.has(kind) && byLetter) facts.push(['channel', { channel: 'email', works: true }])
  if (kind === 'wants_form') {
    if (byLetter) facts.push(['channel', { channel: 'email', works: false }])
    facts.push(['preferred_channel', { channel: 'form' }])
    const url = pickLinks(m, broker, 'wants_form')[0]
    if (url) facts.push(['form_address', { url }], ['form_provider', { provider: provider(url) }])
  }
  if (kind === 'verify_link') {
    facts.push(['confirmation', { by: 'email_link' }])
    const url = pickLinks(m, broker, 'verify_link')[0]
    if (url) facts.push(['confirmation_domain', { domain: hostOf(url) }])
  }
  if (kind === 'wants_id') facts.push(['identity_demanded', { demanded: true }])
  const answersAt = bare(m.replyTo || m.from)
  if (kind !== 'auto_reply' && kind !== 'unclear' && !NO_REPLY.test(answersAt.split('@')[0]!)) facts.push(['contact_email', { email: answersAt }])
  return facts
}
const bare = (a: string) => (a.match(/<([^<>]+)>\s*$/)?.[1] ?? a).trim().toLowerCase()

interface Run {
  outcome: string
  startUrl: string | null
  filled: readonly string[]
  missing: readonly string[]
  humanCheck: boolean | null
}
/** Names of the values a form was given, as the playbook calls the fields. Only those that name one thing. */
const FIELD_OF: Record<string, string> = { fullName: 'full_name', firstName: 'first_name', lastName: 'last_name', email: 'email', city: 'city', region: 'state', state: 'state', country: 'country' }

/** What our own browser saw of a form. */
export function factsOfRun(r: Run): Fact[] {
  const facts: Fact[] = []
  const start = r.startUrl
  if (r.outcome === 'submitted') {
    facts.push(['channel', { channel: 'form', works: true }], ['account_needed', { needed: false }], ['identity_demanded', { demanded: false }])
    if (start) facts.push(['form_address', { url: start }], ['form_provider', { provider: provider(start) }])
    for (const f of new Set(r.filled.flatMap((k) => FIELD_OF[k] ?? []))) facts.push(['field', { field: f, required: false }])
    if (r.humanCheck === false) facts.push(['human_check', { present: false }])
  }
  if (r.humanCheck === true || r.outcome === 'captcha_failed') facts.push(['human_check', { present: true }])
  if (['blocked', 'captcha_failed', 'needs_id', 'not_found'].includes(r.outcome)) facts.push(['channel', { channel: 'form', works: false }])
  if (r.outcome === 'needs_id') facts.push(['identity_demanded', { demanded: true }])
  if (r.outcome === 'not_found' && start) facts.push(['dead_address', { address: start }])
  for (const f of r.missing) if (f !== 'other' && (PLAYBOOK_FIELDS as readonly string[]).includes(f)) facts.push(f === 'account' ? ['account_needed', { needed: true }] : ['field', { field: f, required: r.outcome !== 'submitted' }])
  return facts
}

/**
 * The store with learning behind it. Five writes teach: a reply that was read, mail of a site about an opt-out, a run of a
 * form or an opt-out, a request that ended or bounced, a listing whose removal ended.
 */
export function teach(store: AppStore, o: { playbook: PlaybookStore; log: Logger; ended?: (subject: PlaybookSubject) => Promise<unknown> }): AppStore {
  const { playbook, log } = o
  const quietly = async (what: string, work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (err) {
      if (!(err instanceof ProfileGoneError)) log.error('the playbook could not learn from a case', { what, err })
    }
  }
  const note = async (userId: string, subject: PlaybookSubject, facts: readonly Fact[], evidence: PlaybookEvidence) => {
    for (const [kind, value] of facts) await playbook.note(userId, { subject, kind, value, evidence })
  }
  const over = async (userId: string, ref: string, subject: PlaybookSubject) => {
    if (await playbook.outcome(userId, ref)) await o.ended?.(subject)
  }
  const learning: Partial<AppStore> = {
    async classifyMessage(userId, messageId, kind, quote) {
      await store.classifyMessage(userId, messageId, kind, quote)
      await quietly('reply', async () => {
        const m = await store.getMessage(userId, messageId)
        const r = m?.ref ? await store.getRequest(userId, m.ref) : null
        const broker = r && BROKERS.get(r.brokerId)
        if (m && r && broker && m.authentic) await note(userId, `broker:${r.brokerId}`, factsOfReply(kind, m, broker, r, !!m.inReplyTo && (await store.sentMessageIds(userId)).get(m.inReplyTo) === m.ref), { from: 'reply', id: m.id })
      })
    },
    async addInbound(userId, m) {
      const added = await store.addInbound(userId, m)
      if (m.authentic && !added.duplicate && m.ref?.startsWith('ps-'))
        await quietly('site mail', async () => {
          const site = getSite((await store.getListing(userId, m.ref!.slice(3)))?.siteId ?? '')
          if (!site) return
          const url = pickLinks(m.mail, { id: site.id, name: site.name, domains: site.domains, sources: [] }, 'verify_link')[0]
          if (url) await note(userId, `ps:${site.id}`, [['confirmation', { by: 'email_link' }], ['confirmation_domain', { domain: hostOf(url) }]], { from: 'reply', id: added.id })
        })
      return added
    },
    async addFormRun(userId, ref, result, run) {
      const id = await store.addFormRun(userId, ref, result, run)
      if ((result.kind ?? 'form') === 'form' && result.outcome !== 'unavailable')
        await quietly('form', async () => {
          const r = await store.getRequest(userId, ref)
          if (!r) return
          const subject = `broker:${r.brokerId}` as const
          const start = run?.url ?? result.proof?.startUrl ?? null
          await note(userId, subject, factsOfRun({ outcome: result.outcome, startUrl: start, filled: result.filled ?? [], missing: result.missing ?? [], humanCheck: result.proof?.humanCheck ?? null }), { from: 'form', id })
          if (start) await playbook.ranForm(userId, subject, { from: 'form', id }, { url: start, result })
          // An address others found a form at, and that has none now.
          if (result.outcome === 'not_found' && start) for (const f of (await playbook.read(subject))?.facts ?? []) if (f.kind === 'form_address' && 'url' in f.value && plain(f.value.url) === plain(start)) await playbook.against(userId, f.id, { from: 'form', id })
        })
      return id
    },
    async addOptOutRun(userId, listingId, run) {
      const id = await store.addOptOutRun(userId, listingId, run)
      if (run.kind === 'opt_out' && !run.dryRun && run.result.outcome !== 'unavailable')
        await quietly('opt-out', async () => {
          const site = (await store.getListing(userId, listingId))?.siteId
          if (!site) return
          const { result } = run
          await note(userId, `ps:${site}`, factsOfRun({ outcome: result.outcome, startUrl: result.proof?.startUrl ?? null, filled: [], missing: [], humanCheck: result.proof?.humanCheck ?? null }), { from: 'form', id })
          if (result.proof?.startUrl) await playbook.ranForm(userId, `ps:${site}`, { from: 'form', id }, { url: result.proof.startUrl, result })
        })
      return id
    },
    async saveRequest(userId, request) {
      // Read before it is written over: a request that ended is saved again for many reasons, and ended once.
      const watch = resultOf(request.state, request.refusals) !== null || request.emailDead === true
      const was = watch ? await store.getRequest(userId, request.ref) : null
      await store.saveRequest(userId, request)
      if (!watch) return
      const subject = `broker:${request.brokerId}` as const
      if (request.emailDead && !was?.emailDead)
        await quietly('bounce', async () => {
          // The mailbox that bounced. Whether letters get nowhere at all, the gate decides by what other mailbox there is.
          const email = request.deadAddress ?? BROKERS.get(request.brokerId)?.email
          await note(userId, subject, [...(email ? [['dead_address', { address: email }] as Fact] : []), ['channel', { channel: 'email', works: false }]], { from: 'bounce', id: request.ref })
        })
      if (was?.state !== request.state && resultOf(request.state, request.refusals) !== null) await quietly('end of a request', () => over(userId, request.ref, subject))
    },
    async setListingStatus(userId, listingId, status, extra) {
      const done = await store.setListingStatus(userId, listingId, status, extra)
      // The form handed to the person: for our browser it ended there, whatever they do with it.
      if (status === 'removed' || status === 'opted_out' || status === 'id_refused' || status === 'failed' || (status === 'manual' && extra?.needs === 'site'))
        await quietly('end of an opt-out', async () => {
          const site = (await store.getListing(userId, listingId))?.siteId
          if (site) await over(userId, `ps-${listingId}`, `ps:${site}`)
        })
      return done
    },
  }
  return { ...store, ...learning }
}
const plain = (url: string) => url.replace(/[?#].*$/, '').replace(/\/+$/, '')

// ───────────── for the lead of a case ─────────────

const SITES_SHOWN = 3
const known = (e: PlaybookEntry | null): e is PlaybookEntry => !!e && (e.facts.length > 0 || e.outcomes.total > 0)

/** The playbook in the words of a case: sites, and listings by the short ids the lead was shown. */
export function leadPlaybook(deps: Pick<Deps, 'env' | 'log' | 'playbook' | 'store'>, file: () => CaseFile, listingId: (short: string) => string | undefined): LeadPlaybook | undefined {
  if (!deps.env.playbook.on) return undefined
  const { playbook, store } = deps
  /** The site, and the company behind it: letters go to the second. */
  const read = async (site: string): Promise<string | null> => {
    if (!getSite(site)) return null
    const owner = relatedSubject(`ps:${site}`)
    const entries = await Promise.all([playbook.read(`ps:${site}`), owner ? playbook.read(owner) : null])
    return entries.filter(known).map((e) => shortEntry(e)).join('\n\n') || 'Nothing is known about it yet.'
  }
  const about = async (): Promise<string> => {
    const sites = [...new Set(file().listings.filter((l) => l.approved && !['removed', 'rejected'].includes(l.status)).map((l) => l.siteId))].slice(0, SITES_SHOWN)
    return (await Promise.all(sites.map(async (s) => known(await playbook.read(`ps:${s}`)) || relatedSubject(`ps:${s}`) ? read(s) : ''))).filter((t) => t && t !== 'Nothing is known about it yet.').join('\n\n')
  }
  const refuse = (say: string): PlaybookNoted => ({ ok: false, why: 'no_proof', say })
  return {
    read,
    known: () => about().catch((err) => (deps.log.error('the playbook could not be read', { err }), '')),
    async note({ listing, from, kind, value }) {
      const { userId, listings } = file()
      const l = listings.find((x) => x.id === listingId(listing))
      if (!l) return refuse('There is no such listing in this case.')
      const record = from === 'form' ? (await store.listOptOutRuns(userId, l.id)).filter((r) => r.kind === 'opt_out' && !r.dryRun).at(-1) : (await store.listMessages(userId, { ref: `ps-${l.id}` })).filter((m) => m.direction === 'in' && m.authentic).at(-1)
      if (!record) return refuse(from === 'form' ? 'No form was sent for that listing yet.' : 'That site has not written about that listing.')
      return playbook.note(userId, { subject: `ps:${l.siteId}`, kind, value, evidence: { from, id: record.id } })
    },
  }
}

// ───────────── the strategist ─────────────

/** One look costs a few cents at most, and not every company is looked at on one day. */
const STUDY_USD = 0.1
export const STUDIES_A_DAY = 10

/** Let the strategist look at one company, if there is a reason to. Not on behalf of a customer: it costs nobody's budget, only the day's. */
export async function studyCompany(deps: Pick<Deps, 'env' | 'log' | 'playbook' | 'store' | 'harness'>, subject: PlaybookSubject): Promise<'proposed' | 'nothing' | 'failed' | 'not_now'> {
  const { playbook, store, log, harness } = deps
  if (!harness || !deps.env.playbook.learn || !modelConfigured(deps.env.raw)) return 'not_now'
  if (!(await playbook.toStudy(1000)).includes(subject)) return 'not_now'
  const { caps, modelStrong, model } = readConfig(deps.env.raw)
  const now = Date.now()
  if (caps.globalDayUsd > 0 && (await store.spentByAllSince(now - (now % 86_400_000))) >= caps.globalDayUsd) return 'not_now'
  const study = await playbook.study(subject)
  if (!study) return 'not_now'
  const run = await runStrategist({ harness, model: modelStrong ?? model, study, propose: (p) => playbook.propose(subject, p), maxCostUsd: STUDY_USD })
  await playbook.studied(subject, run.said, run.reason)
  await store.addSpend(HOUSE, { kind: 'strategy', model: run.model, usd: run.costUsd, target: subject, outcome: run.said }).catch((err) => log.error('spend not recorded', { err }))
  log.info('strategist looked at a company', { subject, said: run.said, approach: run.id, costUsd: run.costUsd, ...(run.error ? { error: run.error.slice(0, 200) } : {}) })
  return run.said
}
/** No profile has this id, so the ledger keeps the cost under nobody. */
const HOUSE = 'house'

/** The daily look: trials that only time ends, and companies whose waking was lost. */
export async function strategyTick(deps: Pick<Deps, 'env' | 'log' | 'playbook' | 'store' | 'harness' | 'jobs'>): Promise<{ moved: number; toStudy: number }> {
  if (!deps.env.playbook.on) return { moved: 0, toStudy: 0 }
  let moved = 0
  for (const subject of new Set((await deps.playbook.approaches()).map((a) => a.subject))) moved += (await deps.playbook.review(subject)).length
  const due = deps.harness ? await deps.playbook.toStudy(STUDIES_A_DAY) : []
  for (const subject of due) await deps.jobs.enqueueStudy(subject)
  return { moved, toStudy: due.length }
}
