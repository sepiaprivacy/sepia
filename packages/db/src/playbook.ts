// The broker playbook: what all agents know about each company (docs/playbook.md). This file is the one gate. Nothing else
// writes these tables, and there is no way in that skips a check:
//
//   note        from a customer's case. Names a stored record (a reply, a form run, a bounce). The gate opens that record
//               itself and asks whether it shows the fact, so an agent that was talked into something can only say what a
//               proven record bears out. One customer alone changes nothing for the others.
//   outcome     how a request ended, read from the request itself.
//   research    a file of facts read on public pages, imported by whoever runs the service.
//   catalog     what packages/broker-data already knows.
//   ranForm     a form run of a case: how known ways through it did, and a new one (playbook-recipes.ts).
//   propose     an approach the strategist wants to try (playbook-approaches.ts). It is no fact, and it is measured.
//   add, decide, erase   staff.
//
// Whether a value may be stored and when it counts is decided by plain rules in core/playbook.ts.

import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import {
  PLAYBOOK_VALUES,
  PlaybookNote,
  PlaybookFile,
  type FillProof,
  type FillResult,
  type PlaybookChange,
  type PlaybookEntry,
  type PlaybookEvidence,
  type PlaybookFact,
  type PlaybookImport,
  type PlaybookNoted,
  type PlaybookOutcomes,
  type PlaybookSource,
  type PlaybookValue,
  type PlaybookWhy,
} from '@sepia/contracts'
import {
  cleanAddress,
  cleanMailbox,
  domainMatches,
  domainOf,
  formShows,
  leftEmpty,
  letterAt,
  namesPerson,
  NEVER_GIVEN,
  nuanceProblem,
  PLAYBOOK_MAX_AGE,
  PLAYBOOK_WINDOW,
  playbookSlot,
  PRIVACY_VENDORS,
  PUBLIC_ONLY,
  replyShows,
  resultOf,
  sameNuance,
  senderAccepted,
  standingOf,
  type PlaybookCompany,
  type PlaybookKind,
  type PlaybookResult,
  type PlaybookStanding,
  type PlaybookSubject,
  type ReplyKind,
} from '@sepia/core'
import { user } from './auth-schema.ts'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { createApproachStore, requestKey, type ApproachStore } from './playbook-approaches.ts'
import { createOverviewStore, tallyOf, type OverviewStore } from './playbook-overview.ts'
import { createRecipeStore, forgetRecipeRuns, proofKey, type RecipeStore } from './playbook-recipes.ts'
import { caseFacts, customers, formRuns, householdMembers, messages, peopleSearchListings, peopleSearchOptOuts, peopleSearchProfiles, playbookApproaches, playbookFacts, playbookHistory, playbookOutcomes, playbookPending, playbookSightings, playbookUses, requests, senderDomains } from './schema.ts'

const DAY = 86_400_000
const dayOf = (at: number) => at - (at % DAY)
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Row = typeof playbookFacts.$inferSelect
type Value = Record<string, unknown>

/** What one customer may add about one company in a day, and how many proposals a company may have open. Enough for a long form, not for a flood. */
const PER_CUSTOMER_DAY = 40
const NUANCES_PER_CUSTOMER_DAY = 3
const OPEN_PROPOSALS = 80
/** Hashes of addresses kept for one company, and how long each waits for a second customer. A company that makes a link for everybody fills this and nothing else. */
const PENDING = 500
const PENDING_DAYS = 180

export interface CatalogFact {
  subject: PlaybookSubject
  kind: PlaybookKind
  value: Value
  /** The day of the source it stands in. */
  at: number
}

export interface PlaybookOptions {
  cipher: Cipher
  now?: () => number
  /** The companies there are (packages/broker-data `playbookCompany`). A subject it does not know is refused. */
  company: (subject: string) => PlaybookCompany | undefined
  /** PLAYBOOK: off reads nothing and writes nothing. */
  on: boolean
  /** PLAYBOOK_LEARN: whether customers' cases may add anything. */
  learn: boolean
  /** Profiles that never teach: the made-up people of the demo account. */
  ignore?: (profileId: string) => boolean
}

export interface PlaybookStore extends ApproachStore, RecipeStore, OverviewStore {
  /** What agents may rely on: trusted facts, and how requests ended. Null for a company nobody knows, or with PLAYBOOK=off. */
  read(subject: PlaybookSubject): Promise<PlaybookEntry | null>
  /** The same with every standing, for staff. Agents must not see it: a proposal is one customer's word. */
  readAll(subject: PlaybookSubject): Promise<PlaybookEntry | null>
  note(profileId: string, note: PlaybookNote): Promise<PlaybookNoted>
  /** This customer's case speaks against a fact that has no opposite value: an address or a nuance. */
  against(profileId: string, factId: string, evidence: PlaybookEvidence): Promise<PlaybookNoted>
  /** How the request `ref`, or the opt-out of the listing `ps-<id>`, ended. Called again it corrects the first. False: nothing to write down. */
  outcome(profileId: string, ref: string): Promise<boolean>
  /** Import a file of researched facts (contracts `PlaybookFile`). Checked fact by fact: one that is refused stops no other. */
  research(file: unknown): Promise<PlaybookImport>
  /** Make the catalog's facts what the catalog says today. One that left it no longer stands on it. */
  catalog(facts: readonly CatalogFact[]): Promise<{ added: number; confirmed: number; left: number; refused: { subject: string; kind: string; why: PlaybookWhy }[] }>
  /** Staff say how it is. Any other value in its place is retired, and so is every other address letters could go to. */
  add(fact: { subject: PlaybookSubject; kind: PlaybookKind; value: Value }, by: { who: string; reason?: string }): Promise<PlaybookNoted>
  /** Staff approve or decline. A declined fact stays declined, however many cases bring it again. */
  decide(factId: string, decision: 'approve' | 'decline', by: { who: string; reason?: string }): Promise<PlaybookFact | null>
  /** Take a fact out for good, its text in the history too: something got in that must not be kept. */
  erase(factId: string, by: { who: string }): Promise<boolean>
  history(subject: PlaybookSubject, limit?: number): Promise<PlaybookChange[]>
  /** For staff, over all companies: what waits for a decision, what is doubted, and what is due to be read again, oldest first. */
  attention(limit?: number): Promise<{ proposed: PlaybookFact[]; doubtful: PlaybookFact[]; due: PlaybookFact[] }>
  /** The daily look: standings that only time changes. Returns how many moved. */
  refresh(): Promise<number>
  /** Trusted facts read on public pages, as a file `research` takes. `learned`: also those that only customers' cases taught. */
  exportFile(opts?: { learned?: boolean }): Promise<PlaybookFile>
}

export const PLAYBOOK_SAY: Record<PlaybookWhy, string> = {
  bad_value: 'The value does not have the shape of its kind.',
  not_https: 'Only a plain https address is kept.',
  not_their_domain: 'That address is not on the company\'s own domains or a known privacy vendor\'s. Staff can approve a domain first.',
  holds_a_token: 'That address has a part that may stand for one person. Only the address of the form itself is kept.',
  needs_its_query: 'That address only works with what stands behind the question mark, and that part is never kept.',
  names_a_person: 'The text seems to name a person. Write about the company only.',
  personal_mailbox: 'That mailbox looks like one person\'s own. Only a desk\'s address is kept.',
  personal_data: 'The text holds something that may be personal: a number, an address, a date or a link.',
  gives_orders: 'Describe what the company does. Do not tell anybody what to do.',
  praises_itself: 'That makes requests look finished or needless. Only what a request brought about counts for that.',
  not_a_description: 'Write one or two plain sentences that start with "It", "Its", "The form", "Replies" or the like.',
  learning_off: 'Nothing is learned from cases here.',
  unknown_company: 'There is no such company in the register or the catalog.',
  no_proof: 'There is no such record in this case, or it is not about this company.',
  unproven_sender: 'That mail is not proven to come from the company, so nothing is learned from it.',
  not_shown: 'That record does not show this.',
  public_only: 'This is taken only from a public page or from staff, not from a case.',
  wrong_page: 'This has to be read on the company\'s own page.',
  not_yet: 'That reply has not been read yet.',
  too_many: 'Enough was written down about this company from this case today.',
  bad_day: 'The day is in the future.',
}

const refuse = (why: PlaybookWhy): PlaybookNoted & { ok: false } => ({ ok: false, why, say: PLAYBOOK_SAY[why] })

/** Names of values a form was given (core `formValues`), as the playbook calls the fields. */
const FIELD_OF: Record<string, string> = {
  fullName: 'full_name', firstName: 'first_name', lastName: 'last_name', email: 'email', otherEmails: 'other_emails', city: 'city', region: 'state', state: 'state', country: 'country',
  submitterRole: 'submitter_role', reference: 'reference', requestSubject: 'request_text', requestText: 'request_text', listingUrl: 'listing_url', birthYear: 'birth_year', birthDate: 'birth_date',
}

/** Words in the names of places that stand in many a sentence. */
const PLACE_WORDS = new Set('new san los las the saint fort port city north south east west lake park bay hill hills beach falls springs grove valley united states'.split(' '))

/** The one spelling of a value, so the same fact is one row. */
const keyOf = (value: Value) => JSON.stringify(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))

interface Proof {
  source: PlaybookSource
  key: string
  /** What we know of these people, for the check that none of it is in the value. */
  shows: (kind: PlaybookKind, value: Value) => boolean
  /** Whether it also speaks against other values in the same place. Not when a form was filled in: that shows only that the field is there. */
  denies: (kind: PlaybookKind, value: Value) => boolean
}
const always = () => true

export function createPlaybookStore(db: Db, options: PlaybookOptions): PlaybookStore {
  const { cipher } = options
  const now = options.now ?? Date.now
  const seal = (s: string | undefined) => (s?.trim() ? cipher.encrypt(s.trim().slice(0, 500)) : null)

  /** The company with the domains staff approved for it. Its catalog entry alone never widens. */
  async function companyOf(q: Db | Tx, subject: string): Promise<PlaybookCompany | undefined> {
    const c = options.company(subject)
    if (!c || !subject.startsWith('broker:')) return c
    const extra = await q.select({ domain: senderDomains.domain }).from(senderDomains).where(and(eq(senderDomains.brokerId, subject.slice(7)), eq(senderDomains.status, 'approved')))
    return extra.length ? { ...c, domains: [...new Set([...c.domains, ...extra.map((e) => e.domain)])] } : c
  }
  const ownPage = (url: string, c: PlaybookCompany | undefined) => !!c && c.domains.some((d) => domainMatches(new URL(url).hostname, d))

  /** The value in its fixed shape, or why it cannot be kept. */
  function shape(kind: PlaybookKind, raw: Value, company: PlaybookCompany, how: { isPublic: boolean; byStaff?: boolean }): { ok: true; value: Value } | { ok: false; why: PlaybookWhy } {
    const parsed = PLAYBOOK_VALUES[kind].safeParse(raw)
    if (!parsed.success) return { ok: false, why: 'bad_value' }
    const value = parsed.data as Value
    if (kind === 'contact_email') {
      const m = cleanMailbox(String(value.email), company, how.isPublic)
      return m.ok ? { ok: true, value: { email: m.email } } : m
    }
    if (kind === 'form_address' || kind === 'privacy_page') {
      const a = cleanAddress(String(value.url), company, how.isPublic)
      return a.ok ? { ok: true, value: { url: a.url } } : a
    }
    if (kind === 'dead_address') {
      const address = String(value.address)
      // The address of a mailbox we wrote to ourselves is the register's, whoever it is named after.
      const a = address.includes('@') ? cleanMailbox(address, company, true) : cleanAddress(address, company, how.isPublic)
      return a.ok ? { ok: true, value: { address: 'email' in a ? a.email : a.url } } : a
    }
    if (kind === 'confirmation_domain') {
      const domain = String(value.domain)
      if (!how.isPublic && !cleanAddress(`https://${domain}/`, company).ok) return { ok: false, why: domain.split('.').length > 2 ? 'holds_a_token' : 'not_their_domain' }
      return [...company.domains, ...PRIVACY_VENDORS].some((d) => domainMatches(domain, d)) ? { ok: true, value } : { ok: false, why: 'not_their_domain' }
    }
    if (kind === 'covers') return value.subject !== company.subject && options.company(String(value.subject)) ? { ok: true, value } : { ok: false, why: 'unknown_company' }
    if (kind === 'nuance') {
      const text = String(value.text).replace(/\s+/g, ' ').trim()
      const why = nuanceProblem(text, company, how.byStaff)
      return why ? { ok: false, why } : { ok: true, value: { about: value.about, text } }
    }
    return { ok: true, value }
  }

  /** Whose work it is: one household counts once, however many people are in it. */
  async function witnessesOf(tx: Db | Tx, subject: string, profileId: string): Promise<{ mine: string; all: string[] }> {
    const [m] = await tx.select({ household: householdMembers.householdId }).from(householdMembers).where(eq(householdMembers.profileId, profileId))
    const alone = witnessKey(cipher, subject, profileId)
    if (!m) return { mine: alone, all: [alone] }
    // Work from before they joined a household was counted under the own key of each.
    const people = await tx.select({ id: householdMembers.profileId }).from(householdMembers).where(eq(householdMembers.householdId, m.household))
    return { mine: witnessKey(cipher, subject, m.household), all: [m.household, ...people.map((p) => p.id)].map((id) => witnessKey(cipher, subject, id)) }
  }

  /** Everything we hold that could give this household away in a text or an address, and which of it are names. Read, compared and forgotten. */
  async function knownOf(tx: Tx, profileId: string): Promise<{ known: string[]; names: string[] }> {
    const housemates = await tx.select({ id: householdMembers.profileId }).from(householdMembers).where(sql`${householdMembers.householdId} in (select m.household_id from household_members m where m.profile_id = ${profileId})`)
    const ids = [...new Set([profileId, ...housemates.map((h) => h.id)])]
    const [people, hints, facts, logins, shown] = await Promise.all([
      tx.select().from(customers).where(inArray(customers.userId, ids)),
      tx.select({ hints: peopleSearchProfiles.hints }).from(peopleSearchProfiles).where(and(inArray(peopleSearchProfiles.userId, ids), isNotNull(peopleSearchProfiles.hints))),
      tx.select({ kind: caseFacts.kind, value: caseFacts.value }).from(caseFacts).where(and(inArray(caseFacts.userId, ids), isNotNull(caseFacts.value))),
      tx.select({ email: user.email, name: user.name }).from(user).where(inArray(user.id, ids)),
      tx.select({ details: peopleSearchListings.details }).from(peopleSearchListings).where(inArray(peopleSearchListings.userId, ids)),
    ])
    const known: string[] = []
    const names: string[] = []
    const local = (address: string) => address.split('@')[0]!
    const place = (p: unknown): unknown => (p && typeof p === 'object' ? place((p as { city?: unknown }).city) : typeof p === 'string' && known.push(p.split(',')[0]!.split(/\s+/).filter((w) => !PLACE_WORDS.has(w.toLowerCase())).join(' ')))
    const texts = (v: unknown): void => {
      if (typeof v === 'string' || typeof v === 'number') known.push(String(v))
      else if (v && typeof v === 'object') Object.values(v).forEach(texts)
    }
    for (const p of people) {
      if (p.legalName) names.push(cipher.decrypt(p.legalName))
      if (p.city) place(cipher.decrypt(p.city))
      if (p.mailbox) known.push(local(p.mailbox))
      for (const e of p.knownEmails) known.push(local(cipher.decrypt(e.address)))
      if (p.authorization) names.push(cipher.decrypt(p.authorization.signedName))
    }
    for (const l of logins) {
      known.push(local(l.email))
      if (l.name) names.push(l.name)
    }
    for (const h of hints) {
      const { pastCities, ...rest } = JSON.parse(cipher.decrypt(h.hints!)) as Value
      if (Array.isArray(pastCities)) pastCities.forEach(place)
      for (const n of [rest.otherNames, rest.relatives]) if (Array.isArray(n)) names.push(...n.map(String))
      texts(rest)
    }
    for (const f of facts) {
      const v = JSON.parse(cipher.decrypt(f.value!)) as { text?: string; region?: string }
      if (v.text && (f.kind === 'name' || f.kind === 'relative')) names.push(v.text)
      if (v.region) place(v.text)
      else texts(v.text)
    }
    for (const s of shown) {
      const d = JSON.parse(cipher.decrypt(s.details)) as { name?: string; relatives?: string[]; phones?: string[]; locations?: string[] }
      names.push(...[d.name, ...(d.relatives ?? [])].filter((n): n is string => !!n))
      texts(d.phones)
      d.locations?.forEach(place)
    }
    return { known: [...known, ...names].filter(Boolean), names: names.filter(Boolean) }
  }

  /** The stored record behind a note, and what it can show. The caller's word counts for nothing here. */
  async function prove(tx: Tx, profileId: string, company: PlaybookCompany, evidence: PlaybookEvidence): Promise<{ ok: true; proof: Proof } | { ok: false; why: PlaybookWhy }> {
    const { subject } = company
    const key = proofKey(cipher, evidence.from, evidence.id)
    const [person] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.userId, profileId))
    if (!person || person.status === 'deleting') return { ok: false, why: 'no_proof' }

    /** Whose request or listing it is, as a subject. */
    const subjectOf = async (ref: string): Promise<string | null> => {
      if (ref.startsWith('ps-')) {
        const [l] = await tx.select({ site: peopleSearchListings.siteId }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, profileId), eq(peopleSearchListings.id, ref.slice(3))))
        return l ? `ps:${l.site}` : null
      }
      const [r] = await tx.select({ broker: requests.brokerId }).from(requests).where(and(eq(requests.userId, profileId), eq(requests.ref, ref)))
      return r ? `broker:${r.broker}` : null
    }

    if (evidence.from === 'bounce') {
      const [r] = await tx.select({ broker: requests.brokerId, dead: requests.emailDead, address: requests.deadAddress }).from(requests).where(and(eq(requests.userId, profileId), eq(requests.ref, evidence.id)))
      if (!r || `broker:${r.broker}` !== subject || !r.dead) return { ok: false, why: 'no_proof' }
      // The mailbox that bounced, and only one that is listed for them: the address a ticket desk answered from can be one person's.
      const listed = company.email?.toLowerCase()
      const bounced = r.address ? cipher.decrypt(r.address).toLowerCase() : listed
      const facts = await tx.select().from(playbookFacts).where(and(eq(playbookFacts.subject, subject), inArray(playbookFacts.kind, ['contact_email', 'dead_address'])))
      const of = (f: Row) => ('email' in f.value ? f.value.email : (f.value as PlaybookValue<'dead_address'>).address)
      const contacts = facts.filter((f) => f.kind === 'contact_email')
      const dead = new Set(facts.filter((f) => f.kind === 'dead_address' && f.standing === 'trusted').map(of))
      const given = new Set(contacts.filter((f) => f.standing === 'trusted').map(of))
      // The register's, unless staff took it away.
      if (listed && !contacts.some((f) => of(f) === listed)) given.add(listed)
      const another = [...given].some((m) => m !== bounced && !dead.has(m))
      const theirs = bounced !== undefined && (bounced === listed || contacts.some((f) => of(f) === bounced))
      return { ok: true, proof: { source: 'bounce', key, denies: always, shows: (kind, v) => (kind === 'dead_address' && theirs && v.address === bounced) || (kind === 'channel' && v.channel === 'email' && v.works === false && !another) } }
    }

    if (evidence.from === 'reply') {
      const [m] = await tx.select().from(messages).where(and(eq(messages.userId, profileId), eq(messages.id, evidence.id), eq(messages.direction, 'in')))
      if (!m?.ref || (await subjectOf(m.ref)) !== subject) return { ok: false, why: 'no_proof' }
      const from = bareAddress(cipher.decrypt(m.fromAddr))
      const signed = m.spf !== 'fail' && m.dkim !== 'fail' && (m.spf === 'pass' || m.dkim === 'pass')
      // Any reason on it means it did not simply pass: an unknown sender, or only the customer vouched for it.
      if (m.authentic !== true || m.authReason !== null || m.heldAt !== null || !signed || !senderAccepted(from, { id: '', sources: [], ...company })) return { ok: false, why: 'unproven_sender' }
      const text = cipher.decrypt(m.text)
      const links = [...new Set((text.match(/https:\/\/[^\s<>"'`)\]]+/g) ?? []).map((u) => u.replace(/&amp;/g, '&').replace(/[.,;:!?]+$/, '')))]
      const cleaned = links.flatMap((u) => {
        const c = cleanAddress(u, company)
        return c.ok ? [c.url] : []
      })
      const onDomain = (d: string) => links.some((u) => URL.canParse(u) && domainMatches(new URL(u).hostname, d))
      // A site's confirmation mail is not classified: that it was tied to this listing and holds a link of theirs says what it is.
      const reply = (m.classifiedAs ?? (m.ref.startsWith('ps-') && [...company.domains, ...PRIVACY_VENDORS].some(onDomain) ? 'verify_link' : null)) as ReplyKind | null
      if (!reply) return { ok: false, why: 'not_yet' }
      // Anybody can open an account at a privacy vendor, so an address counts only from the company's own domain.
      const own = company.domains.some((d) => domainMatches(domainOf(from), d))
      // An answer shows that letters get through only where a letter was what they answered.
      const [asked] = await tx.select({ channel: requests.channel }).from(requests).where(and(eq(requests.userId, profileId), eq(requests.ref, m.ref)))
      const thread = m.inReplyTo?.trim().replace(/^<|>$/g, '')
      // On a request that began with the form: only an answer to a letter of ours, by its Message-ID.
      const toLetter = asked?.channel === 'email' || (!!asked && !!thread && (await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, profileId), eq(messages.ref, m.ref), eq(messages.direction, 'out'), inArray(messages.messageId, [thread, `<${thread}>`])))).length > 0)
      const answersAt = [from, m.replyTo ? bareAddress(cipher.decrypt(m.replyTo)) : '']
      return {
        ok: true,
        proof: {
          source: 'reply',
          key,
          denies: always,
          shows: (kind, v) => {
            if (!replyShows(kind, v, reply)) return false
            if (kind === 'channel') return toLetter
            if (kind === 'contact_email') return own && (answersAt.includes(String(v.email)) || new RegExp(`(?:^|[^a-z0-9._-])${String(v.email).replace(/[.]/g, '\\.')}(?![a-z0-9-]|\\.[a-z0-9])`, 'i').test(text))
            if (kind === 'form_address') return own && cleaned.includes(String(v.url))
            if (kind === 'confirmation_domain') return own && onDomain(String(v.domain))
            return true
          },
        },
      }
    }

    // A form run: of a broker's web form, or of a people-search site's opt-out. One our own side lost (no model) saw nothing.
    let outcome: string, start: string | null, end: string | null, proofJson: string | null, filled: string[], missing: string[]
    const [f] = await tx.select().from(formRuns).where(and(eq(formRuns.userId, profileId), eq(formRuns.id, evidence.id)))
    if (f) {
      if (!f.model || f.kind !== 'form' || (await subjectOf(f.ref)) !== subject) return { ok: false, why: 'no_proof' }
      ;({ outcome } = f)
      start = f.startUrl && cipher.decrypt(f.startUrl)
      end = f.finalUrl && cipher.decrypt(f.finalUrl)
      ;[proofJson, filled, missing] = [f.proof, f.filled ?? [], f.missing ?? []]
    } else {
      const [o] = await tx.select().from(peopleSearchOptOuts).where(and(eq(peopleSearchOptOuts.userId, profileId), eq(peopleSearchOptOuts.id, evidence.id)))
      if (!o || !o.model || o.dryRun || o.kind !== 'opt_out' || (await subjectOf(`ps-${o.listingId}`)) !== subject) return { ok: false, why: 'no_proof' }
      ;[outcome, start, end, proofJson, filled, missing] = [o.outcome, null, o.finalUrl && cipher.decrypt(o.finalUrl), o.proof, [], []]
    }
    const seen = proofJson ? (JSON.parse(cipher.decrypt(proofJson)) as Partial<FillProof>) : null
    const addresses = [start ?? seen?.startUrl, end ?? seen?.finalUrl].flatMap((u) => {
      const c = u ? cleanAddress(u, company) : null
      return c?.ok ? [c.url] : []
    })
    const run = { outcome: outcome as FillResult['outcome'], addresses, filled: filled.flatMap((k) => FIELD_OF[k] ?? []), missing, humanCheck: seen?.humanCheck ?? null }
    return { ok: true, proof: { source: 'form', key, shows: (kind, v) => formShows(kind, v, run), denies: (kind, v) => kind !== 'field' || v.required === true || leftEmpty(v, run) } }
  }

  // ───────────── writing ─────────────

  const locked = <T>(subject: string, work: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`playbook:${subject}`}, 0))`)
      return work(tx)
    })

  const log = (tx: Tx, f: Pick<Row, 'subject' | 'id' | 'kind' | 'value'>, line: { what: PlaybookChange['what']; before: PlaybookStanding | null; after: PlaybookStanding | null; source?: PlaybookSource; who?: string; reason?: string }) =>
    tx.insert(playbookHistory).values({ at: now(), subject: f.subject, factId: f.id, kind: f.kind, value: f.value, what: line.what, before: line.before, after: line.after, source: line.source ?? null, who: seal(line.who), reason: seal(line.reason) })

  /** Where every fact of a company stands now, from its row and what cases said lately. */
  async function standings(q: Db | Tx, rows: readonly Row[]): Promise<Map<string, PlaybookStanding>> {
    const at = now()
    const ids = rows.filter((r) => r.customers > 0 || r.contradicted > 0).map((r) => r.id)
    const sightings = ids.length ? await q.select().from(playbookSightings).where(and(inArray(playbookSightings.factId, ids), gte(playbookSightings.day, at - PLAYBOOK_WINDOW), isNotNull(playbookSightings.witness))).orderBy(asc(playbookSightings.id)) : []
    const said = new Map<string, Map<string, { supports: boolean; day: number }>>()
    for (const s of sightings) {
      // What a customer's case showed last is what it says.
      const by = said.get(s.factId) ?? new Map<string, { supports: boolean; day: number }>()
      by.set(s.witness!, { supports: s.supports, day: s.day })
      said.set(s.factId, by)
    }
    return new Map(
      rows.map((r) => {
        const votes = [...(said.get(r.id)?.values() ?? [])]
        const settled = Math.max(r.catalogAt ?? 0, r.researchAt ?? 0, r.decidedAt ?? 0)
        return [
          r.id,
          standingOf({ ...r, value: r.value, held: r.standing === 'trusted', recentFor: votes.filter((v) => v.supports).length, recentAgainst: votes.filter((v) => !v.supports && v.day > settled).length }, at),
        ]
      }),
    )
  }

  /** Bring the stored standings of a company in line, and write down each that moved. Ends every write. */
  async function settle(tx: Tx, subject: PlaybookSubject, said: { what: PlaybookChange['what']; factId?: string; source?: PlaybookSource; who?: string; reason?: string }): Promise<number> {
    const rows = await tx.select().from(playbookFacts).where(eq(playbookFacts.subject, subject))
    const next = await standings(tx, rows)
    let moved = 0
    for (const r of rows) {
      const after = next.get(r.id)!
      const about = r.id === said.factId
      if (after === r.standing && !(about && said.what !== 'standing')) continue
      if (after !== r.standing) {
        moved++
        await tx.update(playbookFacts).set({ standing: after }).where(eq(playbookFacts.id, r.id))
      }
      await log(tx, r, about ? { ...said, before: said.what === 'added' ? null : r.standing, after } : { what: 'standing', before: r.standing, after })
    }
    return moved
  }

  /** The row for this value, made when it is new. A nuance is the same when it says the same. */
  async function rowFor(tx: Tx, subject: PlaybookSubject, kind: PlaybookKind, value: Value, seenAt: number): Promise<{ row: Row; isNew: boolean }> {
    const valueKey = keyOf(value)
    const there = await tx.select().from(playbookFacts).where(and(eq(playbookFacts.subject, subject), eq(playbookFacts.kind, kind)))
    const same = there.find((r) => r.valueKey === valueKey) ?? (kind === 'nuance' ? there.find((r) => sameNuance(r.value as never, value as never)) : undefined)
    if (same) return { row: same, isNew: false }
    const [row] = await tx
      .insert(playbookFacts)
      .values({ id: `pbf_${randomUUID()}`, subject, kind, slot: playbookSlot(kind, value), valueKey, value: value as PlaybookValue, standing: 'proposed', firstSeenAt: seenAt, lastSeenAt: seenAt })
      .returning()
    return { row: row!, isNew: true }
  }

  /** One customer's case for or against one fact. The same record counts once. */
  async function sight(tx: Tx, row: Row, supports: boolean, proof: Pick<Proof, 'source' | 'key'>, who: { mine: string; all: string[] }, today = dayOf(now())): Promise<boolean> {
    const [before] = supports ? await tx.select({ id: playbookSightings.id }).from(playbookSightings).where(and(eq(playbookSightings.factId, row.id), eq(playbookSightings.supports, true), inArray(playbookSightings.witness, who.all))).limit(1) : []
    const [added] = await tx.insert(playbookSightings).values({ factId: row.id, subject: row.subject, supports, source: proof.source, day: today, witness: who.mine, proofKey: proof.key }).onConflictDoNothing().returning({ id: playbookSightings.id })
    if (!added) return false
    await tx
      .update(playbookFacts)
      .set(
        supports
          ? { confirmed: sql`${playbookFacts.confirmed} + 1`, customers: before ? playbookFacts.customers : sql`${playbookFacts.customers} + 1`, learnedFrom: [...new Set([...row.learnedFrom, proof.source])], lastSeenAt: sql`greatest(${playbookFacts.lastSeenAt}, ${today})` }
          : { contradicted: sql`${playbookFacts.contradicted} + 1` },
      )
      .where(eq(playbookFacts.id, row.id))
    return true
  }

  /**
   * An address from a case that nobody else knows may be a link made for this one person, whatever it looks like. True: it is
   * only kept as a hash for now. A second customer's case that brings the same one turns both into an ordinary fact.
   */
  async function waits(tx: Tx, company: PlaybookCompany, kind: PlaybookKind, value: Value, proof: Proof, who: { mine: string; all: string[] }): Promise<{ before: (typeof playbookPending.$inferSelect)[] } | 'waits' | null> {
    const address = String(value.url ?? value.domain ?? value.address ?? '')
    if (!address || address.includes('@')) return null
    if (kind === 'confirmation_domain' && [...company.domains, ...PRIVACY_VENDORS].some((d) => address === d || address === `www.${d}`)) return null
    if (await addressKnown(tx, company.subject, address)) return null
    // Those who joined a household meanwhile are one customer with it.
    if (who.all.length > 1) await tx.update(playbookPending).set({ witness: who.mine }).where(and(eq(playbookPending.subject, company.subject), inArray(playbookPending.witness, who.all)))
    const valueHash = cipher.digest(`playbook:value:${company.subject}:${kind}:${keyOf(value)}`)
    await tx.insert(playbookPending).values({ subject: company.subject, kind, valueHash, source: proof.source, day: dayOf(now()), witness: who.mine, proofKey: proof.key }).onConflictDoNothing()
    const before = await tx.select().from(playbookPending).where(eq(playbookPending.valueHash, valueHash)).orderBy(asc(playbookPending.id))
    if (before.some((p) => !who.all.includes(p.witness))) {
      await tx.delete(playbookPending).where(eq(playbookPending.valueHash, valueHash))
      return { before }
    }
    await tx.execute(sql`delete from playbook_pending where id in (select id from playbook_pending where subject = ${company.subject} order by id desc offset ${PENDING})`)
    return 'waits'
  }

  async function noted(tx: Tx, id: string): Promise<PlaybookNoted> {
    const [row] = await tx.select({ standing: playbookFacts.standing }).from(playbookFacts).where(eq(playbookFacts.id, id))
    return { ok: true, factId: id, standing: row!.standing }
  }

  /** Too much from one customer in a day, or too many open proposals about one company. */
  async function tooMany(tx: Tx, subject: PlaybookSubject, kind: PlaybookKind, who: string[]): Promise<boolean> {
    const [mine] = await tx
      .select({ n: sql<number>`count(distinct ${playbookSightings.factId})::int`, nuances: sql<number>`(count(distinct ${playbookSightings.factId}) filter (where ${playbookFacts.kind} = 'nuance'))::int` })
      .from(playbookSightings)
      .innerJoin(playbookFacts, eq(playbookFacts.id, playbookSightings.factId))
      .where(and(eq(playbookSightings.subject, subject), inArray(playbookSightings.witness, who), eq(playbookSightings.day, dayOf(now()))))
    const [waiting] = await tx.select({ n: sql<number>`count(distinct ${playbookPending.valueHash})::int` }).from(playbookPending).where(and(eq(playbookPending.subject, subject), inArray(playbookPending.witness, who), eq(playbookPending.day, dayOf(now()))))
    if (mine!.n + waiting!.n >= PER_CUSTOMER_DAY || (kind === 'nuance' && mine!.nuances >= NUANCES_PER_CUSTOMER_DAY)) return true
    const [open] = await tx.select({ n: sql<number>`count(*)::int` }).from(playbookFacts).where(and(eq(playbookFacts.subject, subject), eq(playbookFacts.standing, 'proposed')))
    return open!.n >= OPEN_PROPOSALS
  }

  // ───────────── reading ─────────────

  function toFact(r: Row, standing: PlaybookStanding): PlaybookFact {
    const sources: PlaybookSource[] = [...(r.catalogAt !== null ? (['catalog'] as const) : []), ...(r.researchAt !== null ? (['research'] as const) : []), ...r.learnedFrom, ...(r.decided === 'trusted' ? (['staff'] as const) : [])]
    return {
      id: r.id, subject: r.subject, kind: r.kind, value: r.value, standing, sources, page: r.page, readAt: r.researchAt, confirmed: r.confirmed, contradicted: r.contradicted, customers: r.customers,
      firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt, stale: now() - Math.max(r.lastSeenAt, r.decidedAt ?? 0) > PLAYBOOK_MAX_AGE[r.kind],
    }
  }

  /** What staff said first, then what was shown last. */
  const bestFirst = (a: Row, b: Row) => Number(b.decided === 'trusted') - Number(a.decided === 'trusted') || b.lastSeenAt - a.lastSeenAt || b.customers - a.customers || (a.id < b.id ? -1 : 1)

  async function outcomesOf(subject: PlaybookSubject): Promise<PlaybookOutcomes> {
    const rows = await db.select().from(playbookOutcomes).where(eq(playbookOutcomes.subject, subject))
    const by = (of: (r: (typeof rows)[number]) => string, atLeast = 1) => Object.fromEntries([...new Set(rows.map(of))].sort().map((k) => [k, rows.filter((r) => of(r) === k)] as const).filter(([, some]) => new Set(some.map((r) => r.witness)).size >= atLeast).map(([k, some]) => [k, tallyOf(some)]))
    // Under which law somebody wrote says where they live, so a law stands here from two households on. Those of deleted accounts count as one.
    return { ...tallyOf(rows), byChannel: by((r) => r.channel), byLetter: by((r) => r.letter), byLaw: by((r) => r.law, 2) }
  }

  async function entry(subject: PlaybookSubject, all: boolean): Promise<PlaybookEntry | null> {
    const company = options.on ? options.company(subject) : undefined
    if (!company) return null
    const rows = (await db.select().from(playbookFacts).where(eq(playbookFacts.subject, subject)).orderBy(asc(playbookFacts.kind))).sort((a, b) => (a.kind === b.kind ? bestFirst(a, b) : 0))
    const standing = await standings(db, rows)
    // A mailbox our letters came back from stands behind any other.
    const dead = new Set(rows.filter((r) => r.kind === 'dead_address' && standing.get(r.id) === 'trusted').map((r) => (r.value as PlaybookValue<'dead_address'>).address))
    const isDead = (r: Row) => Number(r.kind === 'contact_email' && dead.has((r.value as PlaybookValue<'contact_email'>).email))
    rows.sort((a, b) => (a.kind === b.kind ? isDead(a) - isDead(b) : 0))
    const taken = new Set<string>()
    const facts = rows.flatMap((r) => {
      const s = standing.get(r.id)!
      if (all) return [toFact(r, s)]
      // Two trusted values that cannot both be true: the better one alone.
      if (s !== 'trusted' || (r.slot && taken.has(r.slot))) return []
      if (r.slot) taken.add(r.slot)
      return [toFact(r, s)]
    })
    const asked = new Set(facts.filter((f) => f.kind === 'field' && f.standing === 'trusted').map((f) => (f.value as PlaybookValue<'field'>).field as string))
    const now = await db.select({ status: playbookApproaches.status, plan: playbookApproaches.plan }).from(playbookApproaches).where(and(eq(playbookApproaches.subject, subject), inArray(playbookApproaches.status, ['trial', 'in_use'])))
    return { subject, name: company.name, facts, outcomes: await outcomesOf(subject), weRefuse: NEVER_GIVEN.filter((n) => asked.has(n)), approaches: now.map((a) => ({ status: a.status as 'trial' | 'in_use', plan: a.plan })) }
  }

  const ways = createApproachStore(db, {
    witnessOf: async (ref, subject) => {
      const [r] = await db.select({ userId: requests.userId }).from(requests).where(eq(requests.ref, ref))
      return r ? (await witnessesOf(db, subject, r.userId)).mine : null
    },
    cipher, now, on: options.on, learn: options.learn, locked, read: (subject) => entry(subject, false),
    has: (subject) => {
      const c = options.company(subject)
      return c ? { email: !!c.email, form: c.hasPage === true } : null
    },
  })

  /** An address that is on record in the clear: it came from the catalog, a public page or staff, or two customers' cases brought it. */
  async function addressKnown(q: Db | Tx, subject: string, address: string): Promise<boolean> {
    return (await q.select({ id: playbookFacts.id }).from(playbookFacts).where(and(eq(playbookFacts.subject, subject as PlaybookSubject), sql`${address} in (${playbookFacts.value}->>'url', ${playbookFacts.value}->>'address', ${playbookFacts.value}->>'domain')`)).limit(1)).length > 0
  }

  const recipes = createRecipeStore(db, {
    cipher, now, on: options.on, locked, knownOf, seal, addressKnown,
    learns: (profileId) => options.on && options.learn && !options.ignore?.(profileId),
    company: companyOf,
    prove: async (tx, profileId, company, evidence) => {
      const proven = await prove(tx, profileId, company, evidence)
      return proven.ok ? proven.proof : null
    },
  })

  const byId = async (q: Db | Tx, id: string) => (await q.select().from(playbookFacts).where(eq(playbookFacts.id, id)))[0]

  return {
    ...ways,
    ...recipes,
    ...createOverviewStore(db, { on: options.on, name: (subject) => options.company(subject)?.name }),
    read: (subject) => entry(subject, false),
    readAll: (subject) => entry(subject, true),

    async note(profileId, raw) {
      if (!options.on || !options.learn || options.ignore?.(profileId)) return refuse('learning_off')
      const parsed = PlaybookNote.safeParse(raw)
      if (!parsed.success) return refuse('bad_value')
      const { subject, kind, value: given, evidence } = parsed.data
      if (PUBLIC_ONLY.has(kind)) return refuse('public_only')
      return locked(subject, async (tx) => {
        const company = await companyOf(tx, subject)
        if (!company) return refuse('unknown_company')
        const shaped = shape(kind, given, company, { isPublic: false })
        if (!shaped.ok) return refuse(shaped.why)
        const { value } = shaped
        const proven = await prove(tx, profileId, company, evidence)
        if (!proven.ok) return refuse(proven.why)
        if (!proven.proof.shows(kind, value)) return refuse('not_shown')
        // Every text that did not come from a fixed list. A dead mailbox is the register's own.
        const text = kind === 'nuance' ? value.text : (value.url ?? value.email ?? value.domain ?? (String(value.address ?? '').includes('@') ? undefined : value.address))
        if (typeof text === 'string') {
          const { known, names } = await knownOf(tx, profileId)
          if (namesPerson(text, known, names)) return refuse('names_a_person')
        }
        const who = await witnessesOf(tx, subject, profileId)
        if (await tooMany(tx, subject, kind, who.all)) return refuse('too_many')
        const waiting = await waits(tx, company, kind, value, proven.proof, who)
        if (waiting === 'waits') return { ok: true, factId: null, standing: 'proposed' }
        const denies = proven.proof.denies(kind, value)
        // A form that was filled in bears out whatever is known about that field, and says "not required" only where nothing is.
        const there = denies ? undefined : (await tx.select().from(playbookFacts).where(and(eq(playbookFacts.subject, subject), eq(playbookFacts.slot, playbookSlot(kind, value)!), inArray(playbookFacts.standing, ['trusted', 'proposed'])))).sort((a, b) => Number((b.value as PlaybookValue<'field'>).required) - Number((a.value as PlaybookValue<'field'>).required))[0]
        const { row, isNew } = there ? { row: there, isNew: false } : await rowFor(tx, subject, kind, value, waiting ? waiting.before[0]!.day : dayOf(now()))
        for (const p of waiting?.before ?? []) await sight(tx, (await byId(tx, row.id))!, true, { source: p.source, key: p.proofKey }, { mine: p.witness, all: who.all.includes(p.witness) ? who.all : [p.witness] }, p.day)
        if (!waiting) await sight(tx, row, true, proven.proof, who)
        if (row.slot && denies) for (const other of await tx.select().from(playbookFacts).where(and(eq(playbookFacts.subject, subject), eq(playbookFacts.slot, row.slot)))) if (other.id !== row.id) await sight(tx, other, false, proven.proof, who)
        await settle(tx, subject, isNew ? { what: 'added', factId: row.id, source: proven.proof.source } : { what: 'standing' })
        return noted(tx, row.id)
      })
    },

    async against(profileId, factId, evidence) {
      if (!options.on || !options.learn || options.ignore?.(profileId)) return refuse('learning_off')
      const found = await byId(db, factId)
      if (!found) return refuse('no_proof')
      // Anything else is spoken against by noting what is true instead.
      if (found.kind !== 'nuance' && found.kind !== 'form_address') return refuse('not_shown')
      return locked(found.subject, async (tx) => {
        const [company, row] = [await companyOf(tx, found.subject), await byId(tx, factId)]
        if (!company || !row) return refuse('unknown_company')
        const proven = await prove(tx, profileId, company, evidence)
        if (!proven.ok) return refuse(proven.why)
        const shown = row.kind === 'nuance' ? proven.proof.shows('nuance', row.value) : proven.proof.shows('dead_address', { address: (row.value as PlaybookValue<'form_address'>).url })
        if (!shown) return refuse('not_shown')
        await sight(tx, row, false, proven.proof, await witnessesOf(tx, row.subject, profileId))
        await settle(tx, row.subject, { what: 'standing' })
        return noted(tx, row.id)
      })
    },

    async outcome(profileId, ref) {
      if (!options.on || !options.learn || options.ignore?.(profileId)) return false
      const [person] = await db.select({ law: customers.jurisdiction, status: customers.status }).from(customers).where(eq(customers.userId, profileId))
      if (!person?.law || person.status === 'deleting') return false
      const days = (from: number | null | undefined, to: number | null | undefined) => (from && to && to >= from ? Math.min(999, Math.round((to - from) / DAY)) : null)
      let end: { subject: PlaybookSubject; channel: 'email' | 'form'; law: string; letter: string; result: PlaybookResult; proven: boolean; daysToAnswer: number | null; daysToEnd: number | null } | null = null
      if (ref.startsWith('ps-')) {
        const [l] = await db.select().from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, profileId), eq(peopleSearchListings.id, ref.slice(3))))
        // How our own way ended: a try of our browser that reached the site's form. One that a sister site's request covers has none.
        const runs = l ? await db.select({ at: peopleSearchOptOuts.at, outcome: peopleSearchOptOuts.outcome, model: peopleSearchOptOuts.model, proof: peopleSearchOptOuts.proof }).from(peopleSearchOptOuts).where(and(eq(peopleSearchOptOuts.userId, profileId), eq(peopleSearchOptOuts.listingId, l.id), eq(peopleSearchOptOuts.kind, 'opt_out'), eq(peopleSearchOptOuts.dryRun, false))).orderBy(asc(peopleSearchOptOuts.at)) : []
        const tried = await firstTry(Promise.resolve(runs))
        // Did one of them send it, or may it have, since the listing was last put up? If not, a sister site's request or the person did.
        const pressed = (proof: string | null) => proof !== null && ((JSON.parse(cipher.decrypt(proof)) as { pressedAt?: number | null }).pressedAt ?? null) !== null
        const ours = runs.some((r) => r.at >= (l!.returnedAt ?? 0) && (r.outcome === 'submitted' || r.outcome === 'unconfirmed' || pressed(r.proof)))
        if (l && tried !== null) {
          // Once the form turned our browser away nobody of ours goes back: what went out later the person sent, with their own. So did
          // they where a step only they can take is still noted.
          const sentAt = ours && l.submittedAt !== null && l.needs === null && l.submittedAt >= (l.returnedAt ?? 0) && l.submittedAt <= (l.formClosedAt ?? Infinity) && l.submittedAt < (l.formCardAt ?? Infinity) ? l.submittedAt : null
          const shut = l.formClosedAt !== null || l.formCardAt !== null
          const result: PlaybookResult | null =
            l.status === 'failed' || (l.status === 'manual' && l.needs === 'site') ? 'stuck'
            // Gone, or confirmed, without our form: that says how the person's browser or a letter did. Ours did not get through.
            : sentAt === null && shut && ['removed', 'opted_out', 'id_refused'].includes(l.status) ? 'stuck'
            : l.status === 'id_refused' ? 'refused'
            // Its page did not say that the form arrived, and then the site's own mail did.
            : ours && l.status === 'opted_out' && l.needs === null ? 'opted_out'
            : sentAt === null ? null
            // Only a look that saw it gone. A site that runs no search any more says nothing about its form.
            : l.status === 'removed' && l.removedAt !== null ? 'deleted' : null
          if (result) end = { subject: `ps:${l.siteId}`, channel: 'form', law: person.law, letter: 'request', result, proven: result === 'deleted', daysToAnswer: days(sentAt, l.confirmMailAt), daysToEnd: result === 'deleted' ? days(sentAt, l.removedAt) : null }
        }
      } else {
        const [r] = await db.select().from(requests).where(and(eq(requests.userId, profileId), eq(requests.ref, ref)))
        const result = r && resultOf(r.state as never, r.refusals)
        if (r?.sentAt && result) {
          const [first] = await db.select({ at: messages.at }).from(messages).where(and(eq(messages.userId, profileId), eq(messages.ref, ref), eq(messages.direction, 'in'), eq(messages.authentic, true), gte(messages.at, r.sentAt))).orderBy(asc(messages.at)).limit(1)
          end = { subject: `broker:${r.brokerId}`, channel: r.channel as 'email' | 'form', law: r.jurisdiction, letter: letterAt(r.escalation as 0 | 1 | 2), result, proven: false, daysToAnswer: days(r.sentAt, first?.at), daysToEnd: days(r.sentAt, r.closedAt) }
        } else if (r && (result === 'stuck' || result === 'bounced')) {
          const tried = result === 'bounced' || (await firstTry(db.select({ at: formRuns.at, outcome: formRuns.outcome, model: formRuns.model }).from(formRuns).where(and(eq(formRuns.userId, profileId), eq(formRuns.ref, ref), eq(formRuns.kind, 'form'))).orderBy(asc(formRuns.at)))) !== null
          if (tried) end = { subject: `broker:${r.brokerId}`, channel: result === 'bounced' ? 'email' : 'form', law: r.jurisdiction, letter: 'request', result, proven: false, daysToAnswer: null, daysToEnd: null }
        }
      }
      if (!end || !options.company(end.subject)) return false
      const row = end
      await locked(row.subject, async (tx) => {
        const { mine } = await witnessesOf(tx, row.subject, profileId)
        const [use] = await tx.select().from(playbookUses).where(eq(playbookUses.requestKey, requestKey(cipher, ref)))
        const values = { ...row, day: dayOf(now()), witness: mine, approach: use?.approach ?? null, startedDay: use?.day ?? null }
        await tx.insert(playbookOutcomes).values({ id: `pbo_${randomUUID()}`, requestKey: requestKey(cipher, ref), ...values }).onConflictDoUpdate({ target: playbookOutcomes.requestKey, set: values })
      })
      // An approach that does worse stops with the request that shows it.
      await ways.review(row.subject)
      return true
    },

    async research(raw) {
      const file = PlaybookFile.parse(raw)
      const result: PlaybookImport = { added: 0, confirmed: 0, refused: [] }
      const all = [...file.facts.map((f) => ({ ...f, at: Date.parse(`${f.readOn}T00:00:00Z`) })), ...(file.learned ?? []).map((f) => ({ ...f, page: null, at: Date.parse(`${f.seenOn}T00:00:00Z`) }))]
      // The repository's file comes by every day: what was taken over already costs one look, not one transaction each.
      const known = new Map((await db.select({ subject: playbookFacts.subject, kind: playbookFacts.kind, valueKey: playbookFacts.valueKey, at: playbookFacts.researchAt }).from(playbookFacts).where(isNotNull(playbookFacts.researchAt))).map((r) => [`${r.subject} ${r.kind} ${r.valueKey}`, r.at!]))
      for (const [index, f] of all.entries()) {
        const no = (why: PlaybookWhy) => void result.refused.push({ index, subject: f.subject, kind: f.kind, why, say: PLAYBOOK_SAY[why] })
        if (!options.on) { no('learning_off'); continue }
        if (f.at > now()) { no('bad_day'); continue }
        const plain = f.page && options.company(f.subject)
        const quick = plain ? shape(f.kind, f.value, plain, { isPublic: true }) : null
        if (quick?.ok && (known.get(`${f.subject} ${f.kind} ${keyOf(quick.value)}`) ?? -1) >= f.at) { result.confirmed++; continue }
        await locked(f.subject, async (tx) => {
          const company = await companyOf(tx, f.subject)
          if (!company) return no('unknown_company')
          // What another install learned in its cases is held to the rules for cases.
          const shaped = shape(f.kind, f.value, company, { isPublic: f.page !== null })
          if (!shaped.ok) return no(shaped.why)
          let page: string | null = null
          if (f.page) {
            const u = new URL(f.page)
            page = `https://${u.host}${u.pathname}`
            // Anybody can put a page on the web that says where a company's letters should go.
            const covered = f.kind === 'covers' ? options.company(String(shaped.value.subject)) : undefined
            if (['contact_email', 'form_address', 'privacy_page', 'confirmation_domain', 'dead_address', 'covers'].includes(f.kind) && !ownPage(page, company) && !ownPage(page, covered)) return no('wrong_page')
          } else if (PUBLIC_ONLY.has(f.kind)) return no('public_only')
          const { row, isNew } = await rowFor(tx, f.subject, f.kind, shaped.value, f.at)
          if (!isNew && !page) return
          if (page && f.at > (row.researchAt ?? -1)) await tx.update(playbookFacts).set({ researchAt: f.at, page, lastSeenAt: Math.max(row.lastSeenAt, f.at) }).where(eq(playbookFacts.id, row.id))
          await settle(tx, f.subject, isNew ? { what: 'added', factId: row.id, source: 'research' } : { what: 'standing' })
          result[isNew ? 'added' : 'confirmed']++
        })
      }
      return result
    },

    async catalog(facts) {
      const result: Awaited<ReturnType<PlaybookStore['catalog']>> = { added: 0, confirmed: 0, left: 0, refused: [] }
      if (!options.on) return result
      const wanted = new Map<PlaybookSubject, Map<string, CatalogFact>>()
      for (const f of facts) {
        const company = options.company(f.subject)
        const shaped = company ? shape(f.kind, f.value, company, { isPublic: true }) : ({ ok: false, why: 'unknown_company' } as const)
        if (!shaped.ok || f.kind === 'nuance') {
          result.refused.push({ subject: f.subject, kind: f.kind, why: shaped.ok ? 'public_only' : shaped.why })
          continue
        }
        const of = wanted.get(f.subject) ?? new Map<string, CatalogFact>()
        of.set(`${f.kind} ${keyOf(shaped.value)}`, { ...f, value: shaped.value, at: Math.min(f.at, now()) })
        wanted.set(f.subject, of)
      }
      // Compared in one go: on an ordinary day nothing is written.
      const there = new Map<PlaybookSubject, Map<string, number>>()
      for (const r of await db.select({ subject: playbookFacts.subject, kind: playbookFacts.kind, valueKey: playbookFacts.valueKey, at: playbookFacts.catalogAt }).from(playbookFacts).where(isNotNull(playbookFacts.catalogAt))) there.set(r.subject, (there.get(r.subject) ?? new Map<string, number>()).set(`${r.kind} ${r.valueKey}`, r.at!))
      // A company nobody wrote anything about yet, which is all of them at the first start: in bulk.
      const known = new Set((await db.selectDistinct({ subject: playbookFacts.subject }).from(playbookFacts)).map((r) => r.subject))
      const fresh = [...wanted].filter(([subject]) => !known.has(subject)).flatMap(([subject, of]) => [...of.values()].map((f) => ({ id: `pbf_${randomUUID()}`, subject, kind: f.kind, slot: playbookSlot(f.kind, f.value), valueKey: keyOf(f.value), value: f.value as PlaybookValue, standing: 'trusted' as const, catalogAt: f.at, firstSeenAt: f.at, lastSeenAt: f.at })))
      for (let i = 0; i < fresh.length; i += 500) {
        await db.transaction(async (tx) => {
          const rows = await tx.insert(playbookFacts).values(fresh.slice(i, i + 500)).onConflictDoNothing().returning({ id: playbookFacts.id, subject: playbookFacts.subject, kind: playbookFacts.kind, value: playbookFacts.value })
          if (rows.length) await tx.insert(playbookHistory).values(rows.map((r) => ({ at: now(), subject: r.subject, factId: r.id, kind: r.kind, value: r.value, what: 'added' as const, before: null, after: 'trusted' as const, source: 'catalog' as const })))
          result.added += rows.length
        })
      }
      for (const subject of new Set([...wanted.keys(), ...there.keys()])) {
        if (!known.has(subject)) continue
        const [want, have] = [wanted.get(subject) ?? new Map<string, CatalogFact>(), there.get(subject) ?? new Map<string, number>()]
        if (want.size === have.size && [...want].every(([k, f]) => have.get(k) === f.at)) continue
        await locked(subject, async (tx) => {
          for (const [k, f] of want) {
            if (have.get(k) === f.at) continue
            const { row, isNew } = await rowFor(tx, subject, f.kind, f.value, f.at)
            await tx.update(playbookFacts).set({ catalogAt: f.at, lastSeenAt: Math.max(row.lastSeenAt, f.at) }).where(eq(playbookFacts.id, row.id))
            if (isNew) await log(tx, row, { what: 'added', before: null, after: 'proposed', source: 'catalog' })
            result[isNew ? 'added' : 'confirmed']++
          }
          for (const r of await tx.select().from(playbookFacts).where(and(eq(playbookFacts.subject, subject), isNotNull(playbookFacts.catalogAt)))) {
            if (want.has(`${r.kind} ${r.valueKey}`)) continue
            // A fact that stood on nothing but the catalog goes with it; one that cases or a page bear out too stays.
            const alone = r.researchAt === null && r.customers === 0 && r.decided === null
            await tx.update(playbookFacts).set({ catalogAt: null, ...(alone ? { lastSeenAt: 0 } : {}) }).where(eq(playbookFacts.id, r.id))
            await log(tx, r, { what: 'left_catalog', before: r.standing, after: r.standing, source: 'catalog' })
            result.left++
          }
          await settle(tx, subject, { what: 'standing' })
        })
      }
      return result
    },

    async add(fact, by) {
      if (!options.on) return refuse('learning_off')
      return locked(fact.subject, async (tx) => {
        const company = await companyOf(tx, fact.subject)
        if (!company) return refuse('unknown_company')
        const shaped = shape(fact.kind, fact.value, company, { isPublic: true, byStaff: true })
        if (!shaped.ok) return refuse(shaped.why)
        const at = now()
        const { row, isNew } = await rowFor(tx, fact.subject, fact.kind, shaped.value, dayOf(at))
        // A new mailbox: that the old one bounced says nothing about letters any longer.
        if (fact.kind === 'contact_email') for (const o of await tx.select().from(playbookFacts).where(and(eq(playbookFacts.subject, fact.subject), eq(playbookFacts.slot, 'channel:email')))) {
          if ((o.value as PlaybookValue<'channel'>).works || o.decided !== null || o.researchAt !== null || o.learnedFrom.some((s) => s !== 'bounce')) continue
          await tx.delete(playbookSightings).where(eq(playbookSightings.factId, o.id))
          await tx.update(playbookFacts).set({ customers: 0, lastSeenAt: 0, standing: 'retired' }).where(eq(playbookFacts.id, o.id))
          await log(tx, o, { what: 'corrected', before: o.standing, after: 'retired', source: 'staff', ...by })
        }
        await tx.update(playbookFacts).set({ decided: 'trusted', decidedAt: at, lastSeenAt: Math.max(row.lastSeenAt, dayOf(at)) }).where(eq(playbookFacts.id, row.id))
        const others = await tx.select().from(playbookFacts).where(and(eq(playbookFacts.subject, fact.subject), eq(playbookFacts.kind, fact.kind)))
        for (const o of others) if (o.id !== row.id && o.decided !== 'retired' && (row.slot ? o.slot === row.slot : fact.kind === 'contact_email')) {
          await tx.update(playbookFacts).set({ decided: 'retired', decidedAt: at, standing: 'retired' }).where(eq(playbookFacts.id, o.id))
          await log(tx, o, { what: 'corrected', before: o.standing, after: 'retired', source: 'staff', ...by })
        }
        await settle(tx, fact.subject, { what: isNew ? 'added' : 'approved', factId: row.id, source: 'staff', ...by })
        return noted(tx, row.id)
      })
    },

    async decide(factId, decision, by) {
      const found = options.on ? await byId(db, factId) : undefined
      if (!found) return null
      return locked(found.subject, async (tx) => {
        await tx.update(playbookFacts).set({ decided: decision === 'approve' ? 'trusted' : 'retired', decidedAt: now() }).where(eq(playbookFacts.id, factId))
        await settle(tx, found.subject, { what: decision === 'approve' ? 'approved' : 'declined', factId, source: 'staff', ...by })
        const row = await byId(tx, factId)
        return row ? toFact(row, row.standing) : null
      })
    },

    async erase(factId, by) {
      const found = await byId(db, factId)
      if (!found) return false
      return locked(found.subject, async (tx) => {
        const row = await byId(tx, factId)
        if (!row) return false
        await tx.delete(playbookFacts).where(eq(playbookFacts.id, factId))
        await tx.update(playbookHistory).set({ value: null, reason: null }).where(eq(playbookHistory.factId, factId))
        await tx.insert(playbookHistory).values({ at: now(), subject: row.subject, factId, kind: row.kind, value: null, what: 'erased', before: row.standing, after: null, source: 'staff', who: seal(by.who), reason: null })
        await settle(tx, row.subject, { what: 'standing' })
        return true
      })
    },

    async history(subject, limit = 200) {
      const rows = await db.select().from(playbookHistory).where(eq(playbookHistory.subject, subject)).orderBy(desc(playbookHistory.id)).limit(limit)
      return rows.map((r) => ({ ...r, who: r.who && cipher.decrypt(r.who), reason: r.reason && cipher.decrypt(r.reason) }))
    },

    async attention(limit = 100) {
      if (!options.on) return { proposed: [], doubtful: [], due: [] }
      const of = async (standing: PlaybookStanding) => (await db.select().from(playbookFacts).where(eq(playbookFacts.standing, standing)).orderBy(asc(playbookFacts.lastSeenAt), asc(playbookFacts.id)).limit(standing === 'trusted' ? 5000 : limit)).map((r) => toFact(r, standing))
      const [proposed, doubtful, trusted] = await Promise.all([of('proposed'), of('doubtful'), of('trusted')])
      return { proposed, doubtful, due: trusted.filter((f) => f.stale).slice(0, limit) }
    },

    async refresh() {
      if (!options.on) return 0
      let moved = 0
      await db.delete(playbookPending).where(lt(playbookPending.day, now() - PENDING_DAYS * DAY))
      // What stands on the catalog alone never changes by time.
      const subjects = await db.selectDistinct({ subject: playbookFacts.subject }).from(playbookFacts).where(sql`${playbookFacts.catalogAt} is null or ${playbookFacts.customers} > 0 or ${playbookFacts.contradicted} > 0`)
      for (const { subject } of subjects) moved += await locked(subject, (tx) => settle(tx, subject, { what: 'standing' }))
      return moved
    },

    async exportFile(opts = {}) {
      const rows = await db.select().from(playbookFacts).orderBy(asc(playbookFacts.subject), asc(playbookFacts.kind), asc(playbookFacts.valueKey))
      const standing = await standings(db, rows)
      const day = (at: number) => new Date(at).toISOString().slice(0, 10)
      const trusted = rows.filter((r) => standing.get(r.id) === 'trusted')
      const plain = ({ subject, kind, value }: Row) => ({ subject, kind, value: value as Value })
      const file: PlaybookFile = { format: 1, facts: trusted.filter((r) => r.page && r.researchAt !== null).map((r) => ({ ...plain(r), page: r.page!, readOn: day(r.researchAt!) })) }
      // The catalog's are in the repository already. What staff typed may rest on a customer's mail, so it counts as learned.
      if (opts.learned) file.learned = trusted.filter((r) => r.researchAt === null && r.catalogAt === null && !PUBLIC_ONLY.has(r.kind)).map((r) => ({ ...plain(r), seenOn: day(r.lastSeenAt) }))
      return file
    },
  }
}

/** The first try that reached the company's form. Null: there is none, or only our own side failed. */
const firstTry = async (runs: PromiseLike<{ at: number; outcome: string; model: string }[]>): Promise<number | null> => (await runs).find((r) => r.outcome !== 'unavailable' && !!r.model)?.at ?? null
const bareAddress = (a: string) => (a.match(/<([^<>]+)>\s*$/)?.[1] ?? a).trim().toLowerCase()
/** Made for one company, so the rows of one customer at two companies cannot be put side by side. */
const witnessKey = (cipher: Cipher, subject: string, id: string) => cipher.digest(`playbook:witness:${subject}:${id}`)

/**
 * A deleted account (inside `deleteProfile`'s transaction, before its requests go): the keyed hashes that stood for this
 * person are emptied. What was learned about companies stays, and so do the counts. The household's key goes with its last member.
 */
export async function forgetPlaybookWitness(tx: Tx, cipher: Cipher, profileId: string): Promise<number> {
  const subjects = await tx.execute<{ subject: string }>(sql`select subject from playbook_sightings where witness is not null union select subject from playbook_outcomes where witness is not null union select subject from playbook_pending`)
  const members = await tx.select({ id: householdMembers.profileId, household: householdMembers.householdId }).from(householdMembers).where(sql`${householdMembers.householdId} in (select m.household_id from household_members m where m.profile_id = ${profileId})`)
  const ids = [profileId, ...(members.length === 1 ? [members[0]!.household] : [])]
  const keys = subjects.flatMap(({ subject }) => ids.map((id) => witnessKey(cipher, subject, id)))
  const refs = [
    ...(await tx.select({ ref: requests.ref }).from(requests).where(eq(requests.userId, profileId))).map((r) => r.ref),
    ...(await tx.select({ id: peopleSearchListings.id }).from(peopleSearchListings).where(eq(peopleSearchListings.userId, profileId))).map((l) => `ps-${l.id}`),
  ].map((ref) => requestKey(cipher, ref))
  await forgetRecipeRuns(tx, cipher, profileId)
  if (refs.length) await tx.delete(playbookUses).where(inArray(playbookUses.requestKey, refs))
  if (!keys.length) return 0
  const waiting = await tx.delete(playbookPending).where(inArray(playbookPending.witness, keys)).returning({ id: playbookPending.id })
  const seen = await tx.update(playbookSightings).set({ witness: null, proofKey: null }).where(inArray(playbookSightings.witness, keys)).returning({ id: playbookSightings.id })
  const ended = await tx.update(playbookOutcomes).set({ witness: null, requestKey: null }).where(sql`${inArray(playbookOutcomes.witness, keys)}${refs.length ? sql` or ${inArray(playbookOutcomes.requestKey, refs)}` : sql``}`).returning({ id: playbookOutcomes.id })
  return waiting.length + seen.length + ended.length
}
