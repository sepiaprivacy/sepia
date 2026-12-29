// Your information: every single thing Sepia knows about somebody and uses, given or missing, what it is for, who can receive it, who
// has had it so far, and what removing it changes. The registry of personal fields (packages/core/src/fields.ts) says who receives
// what, computed from the catalog, so this page cannot promise something the code does not do.
//
// An address that is in no letter stands under "No company and no site sees this", not under "Every company we write to sees this":
// the title has to be true for each thing below it. What went out before stays visible in the trail of the item.

import { fieldSites } from '@sepia/broker-data/people-search'
import { EXPORTS_PER_HOUR, WEB_ENGINE_NAMES, type CaseNow, type InfoGroup, type InfoGroupId, type InfoItem, type InfoTrail, type InformationView, type SearchHintsInput, type WebEngine } from '@sepia/contracts'
import { law, listNames, personalFields, withSearchEngines, type FieldDisclosure, type PersonalFieldId } from '@sepia/core'
import type { Customer } from '@sepia/db'
import { aboutThem } from './about.ts'
import { asksView } from './asks.ts'
import { webChoice } from './investigator.ts'
import { letterPreview } from './onboarding.ts'
import { saveHints } from './people-search.ts'
import { siteName } from './pages.ts'
import { getSite } from './sites.ts'
import { onboardingStep } from './views.ts'
import { companyName, Count, count, voiceOf, type Voice } from './voice.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
/** As many as SearchHintsInput and the profile take. */
const ROOM: Partial<Record<PersonalFieldId, number>> = { emails: 10, otherNames: 5, pastCities: 10, relatives: 10, phones: 5 }
const TITLES: Record<InfoGroupId, string> = {
  companies: 'Every company we write to sees this',
  sites: 'Only the sites we search see this',
  insisting: 'Only a site that insists sees this',
  nobody: 'No company and no site sees this',
}
const NEVER = ['Social Security numbers', 'Passports, driver licenses and other IDs', 'Photos of you', 'Passwords', 'Card numbers']

interface Entry {
  item: InfoItem
  group: InfoGroupId
  /** What is stored, for finding it in what went out and for taking it away. */
  raw: string | null
  /** The part of it that stands in letters and searches. */
  words: string[]
}

const cityText = (c: { city: string; region?: string | null | undefined }) => [c.city, c.region].filter(Boolean).join(', ')

async function entries(deps: Deps, login: string, profileId: string): Promise<{ customer: Customer; voice: Voice; hints: SearchHintsInput; all: Entry[]; engines: string[]; web: CaseNow['web'] }> {
  const { store } = deps
  const customer = await store.ensureCustomer(profileId)
  const [hints, user, web, asks] = await Promise.all([store.getSearchHints(profileId), store.getUser(login), webChoice(deps, profileId), asksView(deps, login, profileId)])
  const v = voiceOf(profileId, customer.legalName)
  const fields = personalFields(fieldSites())
  // Turned off, or without removal, an engine receives nothing and is named nowhere on this page as somebody who gets it.
  const engines = web?.answer === true ? web.engines : []
  const of = (id: PersonalFieldId): FieldDisclosure => (engines.length ? { ...withSearchEngines(fields[id], engines), sentTo: withSearchEngines(fields[id], engines).sentTo.map((s) => s.replace(', unless you turn that off', '')) } : fields[id])
  const groupOf = (id: PersonalFieldId): InfoGroupId => {
    const d = of(id)
    if (d.sentTo.some((s) => s.startsWith('Every data broker'))) return 'companies'
    if (d.usedFor.includes('search') && d.sites.length === 0) return 'sites'
    if (d.sites.length) return 'insisting'
    return d.usedFor.includes('web_search') ? 'sites' : 'nobody'
  }
  const helps = (id: PersonalFieldId): string | null => {
    const a = asks.items.find((x) => (x.do.type === 'field' && x.do.field === id && (x.settles > 0 || x.kind === 'city')) || (id === 'pastCities' && x.kind === 'place'))
    return a ? (a.kind === 'place' ? `${Count(a.settles, 'page')} ${a.settles === 1 ? 'shows' : 'show'} ${a.marks[0]}, and we cannot tell whether ${a.settles === 1 ? 'it is' : 'they are'} ${v.you}.` : a.why) : null
  }
  const all: Entry[] = []
  const put = (field: PersonalFieldId, x: Partial<InfoItem> & Pick<InfoItem, 'note'> & { raw?: string | null; words?: string[]; key?: string; group?: InfoGroupId }) => {
    const d = of(field)
    const { raw = null, words = raw ? [raw] : [], key, group = groupOf(field), ...over } = x
    const value = over.value !== undefined ? over.value : raw
    all.push({
      group, raw, words,
      item: {
        id: key ? `${field}:${store.askDigest(profileId, key)}` : field,
        field, label: d.label, value, status: value === null ? 'missing' : 'given',
        why: aboutThem(d.why, v.name), usedFor: d.usedFor, sentTo: d.sentTo, storage: d.storage,
        email: null, helps: value === null ? helps(field) : null, actions: value === null ? ['add'] : ['change', 'remove'], removing: null, fixed: null, ...over,
      },
    })
  }

  // ── what letters carry ──
  put('legalName', { label: 'Name', raw: customer.legalName, note: 'Companies and sites file people under it.', actions: customer.legalName ? ['change'] : ['add'], fixed: customer.legalName ? `Nobody can be asked to delete ${v.name ? `${v.your} data` : 'your data'} without a name. A new one needs a new signature.` : null })
  const home = customer.city ? cityText({ city: customer.city, region: customer.region }) : customer.jurisdiction && customer.jurisdiction !== 'us-other' ? (customer.region ?? law(customer.jurisdiction).place) : (customer.region ?? customer.country)
  put('place', {
    label: `Where ${v.name ? `${v.name} lives` : 'you live'}`, raw: home, words: customer.city ? [customer.city] : [], note: `Tells ${v.you} apart from others, and decides which law we name.`, helps: helps('place'),
    actions: home ? (customer.city ? ['change', 'remove'] : ['change']) : ['add'],
    removing: customer.city ? 'Only the city goes. Some sites cannot be searched without one, and companies find you less often.'.replace('find you', `find ${v.you}`) : null,
    fixed: home && !customer.city ? 'The state or country stays: it decides which law we name.' : null,
  })
  const signIn = login === profileId && deps.env.mode !== 'self' ? (user?.email ?? null) : null
  const isSignIn = (a: string) => a.toLowerCase() === signIn?.toLowerCase()
  const emails = [...customer.knownEmails, ...(signIn && !customer.knownEmails.some((e) => isSignIn(e.address)) ? [{ address: signIn, verifiedAt: customer.createdAt, letters: false }] : [])]
  for (const e of emails) {
    const listed = e.letters !== false && e.verifiedAt != null
    const mine = isSignIn(e.address)
    put('emails', {
      label: 'Email', raw: e.address, key: e.address, group: listed ? 'companies' : 'nobody',
      note: [e.verifiedAt == null ? 'Not confirmed. In no letter until you open the link we sent.' : listed ? 'Confirmed. New letters list it.' : 'Confirmed. Kept out of letters.', mine && 'You sign in with this one.'].filter(Boolean).join(' '),
      ...(listed ? {} : { sentTo: [], usedFor: ['matching'] }),
      email: { confirmedAt: e.verifiedAt, inLetters: listed, signIn: mine },
      actions: [...(e.verifiedAt == null ? (['resend'] as const) : []), ...(e.letters === false ? (['letters_on'] as const) : (['letters_off'] as const)), ...(mine ? [] : (['remove'] as const))],
      removing: mine ? null : !listed ? 'We forget it. No new letter lists it, so nothing else changes.' : `New letters leave it out. Companies that know ${v.you} only by email may not find ${v.you}. Letters already sent cannot be called back.`,
      fixed: mine ? 'You sign in with it. It can be kept out of letters.' : null,
    })
  }
  if (emails.length < ROOM.emails!) put('emails', { label: emails.length ? 'Another email' : 'Email', value: null, note: 'Companies match records by email.' })

  // ── lists: one entry each, and one empty line when there is none ──
  const stopSearching = `We stop searching for it. What was found under it stays in ${v.your} reports.`
  const lists: [PersonalFieldId, string, readonly { text: string; words?: string[] }[], string, string][] = [
    ['otherNames', 'Other name', (hints.otherNames ?? []).map((text) => ({ text })), 'Sites keep old names for years.', stopSearching],
    ['pastCities', `City ${v.name ? `${v.name} lived` : 'you lived'} in`, (hints.pastCities ?? []).map((c) => ({ text: cityText(c), words: [c.city] })), 'Sites keep old addresses.', stopSearching],
    ['phones', 'Phone number', (hints.phones ?? []).map((text) => ({ text })), 'We compare it with what a page shows.', `Pages that show it no longer settle themselves, so we ask about more of them.`],
    ['relatives', 'Family', (hints.relatives ?? []).map((text) => ({ text })), 'We compare it with what a page shows.', `Pages that name them no longer settle themselves, so we ask about more of them.`],
  ]
  for (const [field, label, values, note, removing] of lists) {
    const more = values.length < ROOM[field]!
    for (const x of values) put(field, { label, raw: x.text, words: x.words ?? [x.text], key: x.text, note, removing, actions: ['change', 'remove', ...(more ? (['add'] as const) : [])] })
    if (!values.length) put(field, { label, note })
  }
  const twin = hints.sameNameRelative
  put('sameNameRelative', { label: 'A relative with the same name', raw: twin ? (twin.has ? (twin.birthYear ? `Yes, born ${twin.birthYear}` : 'Yes') : 'No') : null, words: [], note: 'It keeps us from taking their page for the wrong one.', ...(twin && !twin.has ? { status: 'none' as const } : {}), removing: 'We ask about more pages, and some may be theirs.' })

  // ── what one site insists on ──
  const [year, date] = [of('birthYear'), of('birthDate')]
  put('birthYear', {
    raw: hints.birthYear ? String(hints.birthYear) : null, words: [],
    note: year.sites.length ? `${listNames(year.sites)} ${year.sites.length === 1 ? 'gets' : 'get'} it, or the age. We also use it to tell ${v.you} from others.` : `We use it to tell ${v.you} from others.`,
    ...(hints.birthDate ? { actions: [], fixed: 'It is part of the date of birth.' } : { removing: `We ask about more pages.${year.sites.length ? ` ${listNames(year.sites)} may not act without it.` : ''} What was already sent cannot be called back.` }),
  })
  if (hints.birthDate || date.sites.length) put('birthDate', { raw: hints.birthDate ?? null, words: [], note: date.sites.length ? `${listNames(date.sites)} ${date.sites.length === 1 ? 'does' : 'do'} not act without it.` : 'No site needs it today, so we do not use it.', removing: date.sites.length ? `${listNames(date.sites)} will not act without it. The birth year stays.` : 'Nothing changes. The birth year stays.' })

  return { customer, voice: v, hints, all, engines, web }
}

export async function informationView(deps: Deps, login: string, profileId: string, now = Date.now()): Promise<InformationView> {
  const { customer, voice, all, engines, web } = await entries(deps, login, profileId)
  const [kept, exports] = await Promise.all([deps.store.keptCounts(profileId), deps.store.countEvents(profileId, 'data_exported', now - HOUR)])
  const a = customer.authorization
  const title = (id: InfoGroupId) => (id === 'sites' && engines.length ? `Only the sites we search see this, and ${listNames(engines)}` : TITLES[id])
  return {
    about: voice.name,
    groups: (Object.keys(TITLES) as InfoGroupId[]).flatMap((id): InfoGroup[] => {
      const items = all.filter((e) => e.group === id).map((e) => e.item)
      return items.length ? [{ id, title: title(id), items }] : []
    }),
    signed: { required: deps.env.mode !== 'self', at: a?.signedAt ?? null, by: a?.signedName ?? null, revokedAt: a ? null : customer.authorizationRevokedAt, stoppedAt: customer.stoppedByPersonAt ?? null },
    step: onboardingStep(customer, deps.env.mode),
    engines: web && { names: web.engines, on: web.answer },
    kept,
    never: NEVER,
    export: { left: Math.max(0, EXPORTS_PER_HOUR - exports), perHour: EXPORTS_PER_HOUR },
  }
}

const has = (text: string, words: readonly string[]) => words.some((w) => text.toLowerCase().includes(w.toLowerCase()))
/** Which of the values a form can be given hold this field (core `formValues`). */
const IN_FORMS: Partial<Record<PersonalFieldId, readonly string[]>> = { legalName: ['fullName', 'firstName', 'lastName', 'requestText'], place: ['city'], emails: ['otherEmails'] }

/** Who has had one item so far. Null: there is no such item. */
export async function informationTrail(deps: Deps, login: string, profileId: string, id: string): Promise<InfoTrail | null> {
  const { store } = deps
  const { all } = await entries(deps, login, profileId)
  const e = all.find((x) => x.item.id === id)
  if (!e || e.raw === null) return null
  const { field } = e.item
  const inLetters = field === 'legalName' || field === 'place' || field === 'emails'
  const [messages, runs, asked, optOuts, listings, requests] = await Promise.all([
    inLetters ? store.listMessages(profileId, { limit: 100_000 }) : [],
    inLetters ? store.listAllFormRuns(profileId) : [],
    store.searchesAsked(profileId),
    store.listOptOutRuns(profileId),
    store.listListings(profileId),
    store.listRequests(profileId),
  ])
  const brokerOf = new Map(requests.map((r) => [r.ref, r.brokerId]))
  // Read in the letters themselves: what the words say is what went out, whatever is on file today.
  const letters = e.words.length ? messages.filter((m) => m.direction === 'out' && m.ref && brokerOf.has(m.ref) && has(m.text, e.words)) : []
  const forms = runs.filter((f) => f.outcome === 'submitted' && brokerOf.has(f.ref) && f.filled.some((k) => IN_FORMS[field]?.includes(k)))
  const searches = !e.words.length ? [] : asked.filter((a) => a.sent !== false && (a.siteId.startsWith('web-') ? has(a.label, e.words) : field === 'place' || field === 'pastCities' ? !!a.place && has(a.place, e.words) : field === 'legalName' || field === 'otherNames' ? has(a.name, e.words) : false))
  const siteOf = new Map(listings.map((l) => [l.id, l.siteId]))
  // A site that insists on the detail got it with every form that went through; nobody else does.
  const insisted = field === 'birthYear' || field === 'birthDate' ? optOuts.filter((o) => o.outcome === 'submitted' && !o.dryRun && o.kind === 'opt_out' && getSite(siteOf.get(o.listingId) ?? '')?.formRequires?.includes(field)) : []
  const named = (siteId: string) => (siteId.startsWith('web-') ? (WEB_ENGINE_NAMES[siteId.slice(4) as WebEngine] ?? siteId) : siteName(siteId))
  const sites = [...new Set([...searches.map((s) => named(s.siteId)), ...insisted.map((o) => named(siteOf.get(o.listingId)!))])].sort((a, b) => a.localeCompare(b))
  const companies = new Set([...letters.map((m) => m.ref!), ...forms.map((f) => f.ref)]).size
  const times = [...letters, ...forms, ...searches, ...insisted].map((x) => x.at)
  const who = [...(companies ? [count(companies, 'company', 'companies')] : []), ...(sites.length ? [count(sites.length, 'site')] : [])]
  const last = letters.at(-1)
  let letter: InfoTrail['letter'] = last ? { sent: true, at: last.at, company: companyName(brokerOf.get(last.ref!)), to: last.to, subject: last.subject, text: last.text, marks: found(last.text, e.words) } : null
  if (!letter && inLetters && e.words.length) {
    const next = (await letterPreview(deps, profileId)).letter
    if (next && has(next.body, e.words)) letter = { sent: false, at: null, company: next.broker, to: next.to, subject: next.subject, text: next.body, marks: found(next.body, e.words) }
  }
  return {
    id,
    companies,
    sites,
    firstAt: times.length ? Math.min(...times) : null,
    lastAt: times.length ? Math.max(...times) : null,
    said: who.length
      ? `${who.join(' and ').replace(/^./, (c) => c.toUpperCase())} ${companies + sites.length === 1 ? 'has' : 'have'} had it so far.`
      : e.group === 'nobody' ? 'Nobody has had it from us.' : `Nobody has had it from us so far.${letter ? ` This is how it stands in the first letter.` : ''}`,
    letter,
  }
}

/** The words as they are written there. */
const found = (text: string, words: readonly string[]): string[] => [...new Set(words.flatMap((w) => { const i = text.toLowerCase().indexOf(w.toLowerCase()); return i < 0 ? [] : [text.slice(i, i + w.length)] }))]

/** Takes one item away. What it changes was said before (`removing`); what was sent stays sent. */
export async function removeInformation(deps: Deps, login: string, profileId: string, id: string): Promise<{ status: 404 | 409; error: string; message: string } | null> {
  const { store } = deps
  const { all, hints } = await entries(deps, login, profileId)
  const e = all.find((x) => x.item.id === id && x.raw !== null)
  if (!e) return { status: 404, error: 'not_found', message: 'That is not on this profile any more.' }
  if (!e.item.actions.includes('remove')) return { status: 409, error: 'cannot_remove', message: e.item.fixed ?? 'This cannot be removed.' }
  const without = (xs: readonly string[] | null | undefined) => (xs ?? []).filter((x) => x !== e.raw)
  const orNull = <T>(xs: T[]) => (xs.length ? xs : null)
  switch (e.item.field) {
    case 'emails':
      await store.removeKnownEmail(profileId, e.raw!)
      await store.addEvent(profileId, { actor: 'user', kind: 'email_removed', ref: null, summary: 'You removed an email address. Letters sent from now on do not list it.' })
      return null
    case 'place':
      await store.updateCustomer(profileId, { city: null })
      await store.addEvent(profileId, { actor: 'user', kind: 'profile_saved', ref: null, summary: 'You removed the city from the profile.' })
      return null
    // An empty list is an answer ("none"): without it the question for another name would come back at once.
    case 'otherNames': await saveHints(deps, profileId, { otherNames: without(hints.otherNames) }); return null
    case 'phones': await saveHints(deps, profileId, { phones: orNull(without(hints.phones)) }); return null
    case 'relatives': await saveHints(deps, profileId, { relatives: orNull(without(hints.relatives)) }); return null
    case 'pastCities': await saveHints(deps, profileId, { pastCities: orNull((hints.pastCities ?? []).filter((c) => cityText(c) !== e.raw)) }); return null
    case 'birthYear': await saveHints(deps, profileId, { birthYear: null }); return null
    case 'birthDate': await saveHints(deps, profileId, { birthDate: null }); return null
    case 'sameNameRelative': await saveHints(deps, profileId, { sameNameRelative: null }); return null
    default: return { status: 409, error: 'cannot_remove', message: 'This cannot be removed.' }
  }
}
