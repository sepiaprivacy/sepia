// Every piece of personal information Sepia collects (or may collect), what it is for and who receives it. One source
// of truth: the app renders every form's "Used for … · Sent to …" line, its "Why?" text and the "What we do with your
// information" screen from this, and the API writes its "add your birth year" tasks from it.
//
// `sentTo` is computed from the people-search catalog where it depends on it (which sites' opt-outs require a birth
// year, which sites' searches take a phone number or an age), so a catalog change changes what the person is told.
// Core does not depend on the catalog: callers pass the sites in (`@sepia/broker-data/people-search` `fieldSites()`,
// or the app's generated copy).

export type PersonalFieldId = 'legalName' | 'emails' | 'place' | 'jurisdiction' | 'phones' | 'otherNames' | 'pastCities' | 'relatives' | 'sameNameRelative' | 'birthYear' | 'birthDate' | 'inviteEmail' | 'productUpdates' | 'waitlistEmail'

/** What a piece of information is used for. */
export type FieldUse = 'letters' | 'search' | 'matching' | 'opt_out_forms' | 'web_search' | 'invitation' | 'product_updates' | 'waitlist'

/**
 * A birth detail a people-search site's opt-out will not proceed without. `birthDate` means the full date; a site that
 * needs only the year gets only the year.
 */
export type BirthDetail = 'birthYear' | 'birthDate'
/** What a site's opt-out form requires beyond name, place and the Sepia mailbox. */
export type FormRequirement = BirthDetail
export const FORM_REQUIREMENTS: readonly FormRequirement[] = ['birthYear', 'birthDate']

/** The catalog facts the registry needs about one people-search site. */
export interface FieldSite {
  name: string
  formRequires?: readonly FormRequirement[]
  searchInputs?: readonly string[]
}

export interface FieldDisclosure {
  id: PersonalFieldId
  label: string
  /** One plain sentence: why Sepia asks. */
  why: string
  usedFor: FieldUse[]
  /**
   * Who receives it, one short phrase each: the brokers and sites it is sent to, and the AI providers when it is put in
   * a model prompt. Empty: it is not sent to any broker, site or AI provider.
   */
  sentTo: string[]
  /** The sites named in `sentTo`, when it depends on the catalog. */
  sites: string[]
  required: boolean
  /** What happens without it. */
  withoutIt: string
  storage: string
}

export const FIELD_USE_LABEL: Record<FieldUse, string> = {
  letters: 'letters to data brokers',
  search: 'searching people-search sites',
  matching: 'recognizing your listings',
  opt_out_forms: 'opt-out forms',
  web_search: 'web searches, unless you turn them off',
  invitation: 'your household invitation',
  product_updates: 'optional product updates',
  waitlist: 'telling you when Sepia opens',
}

const STORED = 'Encrypted before it is stored. In your data export; deleted from Sepia with your account.'
/** For a detail that goes out in letters or forms: deleting the account cannot pull it back. */
const SENT = `${STORED} Requests already sent cannot be recalled.`
const NOT_SENT =
  'Never sent to a data broker or a people-search site. Your agent compares it with listings on its own side. When it matches a listing, the “Is this you?” card in your dashboard says what matched. A notification or an email about the card never shows it.'
/** For a detail that is also compared with listings: what the person may see of it afterwards. */
const MATCH_CARD = 'When it matches a listing, the “Is this you?” card in your dashboard says what matched. A notification or an email about the card never shows it.'
/**
 * The AI providers, named on every field whose value is put in a model prompt: the values a form may be filled with
 * (`formValues`, the people-search opt-out values) and the values a model-driven search types.
 */
export const AI_RECIPIENT = 'AI model providers (through OpenRouter), when your agent fills a form or searches a site for you'
const AI_FOR_SITE = 'The AI model provider (through OpenRouter) that fills that form or runs that search'

/** The order fields appear in on the "What we do with your information" screen. */
export const PERSONAL_FIELD_IDS: readonly PersonalFieldId[] = ['legalName', 'emails', 'place', 'jurisdiction', 'phones', 'otherNames', 'pastCities', 'relatives', 'sameNameRelative', 'birthYear', 'birthDate', 'inviteEmail', 'productUpdates', 'waitlistEmail']

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Catalog sites whose opt-out requires this birth detail. A site that needs the full date also needs the year. */
export function sitesRequiring(sites: readonly FieldSite[], detail: BirthDetail): string[] {
  return sites.filter((s) => s.formRequires?.includes(detail)).map((s) => s.name)
}

/** Every disclosure, computed against the given catalog sites. */
export function personalFields(sites: readonly FieldSite[] = []): Record<PersonalFieldId, FieldDisclosure> {
  const yearSites = sitesRequiring(sites, 'birthYear')
  const dateSites = sitesRequiring(sites, 'birthDate')
  const ageSearch = sites.filter((s) => s.searchInputs?.includes('age')).map((s) => s.name)
  const removal = 'People-search sites, to find your listing and remove it'
  // Other names and past cities are typed into a site's own search, like the legal name and current city. Nothing else.
  const searching = 'People-search sites, typed into their search to find your listings'

  const f = (d: Omit<FieldDisclosure, 'storage' | 'sites'> & { sites?: string[]; storage?: string }): FieldDisclosure => ({ storage: STORED, sites: [], ...d })

  return {
    legalName: f({
      id: 'legalName',
      label: 'Full legal name',
      why: 'Brokers file people under their legal name, so every letter, search and opt-out uses it exactly as you type it.',
      usedFor: ['letters', 'search', 'matching', 'opt_out_forms'],
      sentTo: ['Every data broker we write to', removal, AI_RECIPIENT],
      required: true,
      withoutIt: 'Sepia cannot ask anyone to delete your data.',
      storage: SENT,
    }),
    emails: f({
      id: 'emails',
      label: 'Email addresses',
      why: 'Brokers match records by email. Every letter lists the addresses confirmed for letters on your profile, so brokers can find those records and delete them. That means brokers see these addresses.',
      usedFor: ['letters', 'matching'],
      sentTo: ['Every data broker we write to (only the addresses confirmed for letters)', AI_RECIPIENT],
      required: false,
      withoutIt: 'Brokers that file people by email may not find you. A broker’s own web form may be given these addresses too. People-search opt-out forms get your Sepia mailbox, never these.',
      storage: SENT,
    }),
    place: f({
      id: 'place',
      label: 'City and state',
      why: 'Many people share your name. Your city and state tell brokers and people-search sites which one is you.',
      usedFor: ['letters', 'search', 'matching', 'opt_out_forms'],
      sentTo: ['Every data broker we write to', removal, AI_RECIPIENT],
      required: false,
      withoutIt: 'Your state comes from where you live. Without a city, some sites cannot be searched and brokers find you less often.',
      storage: SENT,
    }),
    jurisdiction: f({
      id: 'jurisdiction',
      label: 'Where you live',
      why: 'Your state or country decides which privacy law your letters name, if Sepia has one on file for it, and which deadline they state. People-search sites that search by place get your state too.',
      usedFor: ['letters', 'search', 'matching', 'opt_out_forms'],
      sentTo: ['Every data broker we write to', removal, AI_RECIPIENT],
      required: true,
      withoutIt: 'Sepia cannot tell which law, if any, to name in your letters.',
      storage: 'Stored as a country and a law, not encrypted. In your data export; deleted from Sepia with your account. Requests already sent cannot be recalled.',
    }),
    phones: f({
      id: 'phones',
      label: 'Phone numbers',
      why: 'Listings often show phone numbers. One that matches tells your agent a listing is you, so it asks you less.',
      usedFor: ['matching'],
      sentTo: [],
      required: false,
      withoutIt: 'Your agent asks you about more listings.',
      storage: `${STORED} ${NOT_SENT}`,
    }),
    otherNames: f({
      id: 'otherNames',
      label: 'Other names',
      why: 'Brokers keep old names. Your agent also searches people-search sites under a maiden name, nickname or earlier name you list, and recognizes listings filed under it.',
      usedFor: ['search', 'matching'],
      sentTo: [searching],
      required: false,
      withoutIt: 'Listings under another name are not looked for, and one that turns up may need your answer.',
      storage: `${STORED} ${MATCH_CARD}`,
    }),
    pastCities: f({
      id: 'pastCities',
      label: 'Places you lived before',
      why: 'Listings keep old addresses. Your agent also searches people-search sites for you in the cities you list, and a past city that matches tells it a listing is you.',
      usedFor: ['search', 'matching'],
      sentTo: [searching],
      required: false,
      withoutIt: 'Listings at an old address are not looked for, and your agent asks you about more listings.',
      storage: `${STORED} ${MATCH_CARD}`,
    }),
    relatives: f({
      id: 'relatives',
      label: 'Relatives’ names',
      why: 'People-search sites list relatives. A name that matches tells your agent a listing is you.',
      usedFor: ['matching'],
      sentTo: [],
      required: false,
      withoutIt: 'Your agent asks you about more listings.',
      storage: `${STORED} ${NOT_SENT}`,
    }),
    sameNameRelative: f({
      id: 'sameNameRelative',
      label: 'A relative with the same name',
      why: 'A father and son with one name share a home, a phone and relatives, so sites mix them up. Knowing that there are two, and their birth year if you have it, keeps your agent from taking their listing for yours.',
      usedFor: ['matching'],
      sentTo: [],
      required: false,
      withoutIt: 'Your agent asks you about more listings, and some may be theirs.',
      storage: `${STORED} ${NOT_SENT} Your agent never searches for them.`,
    }),
    birthYear: f({
      id: 'birthYear',
      label: 'Birth year',
      why:
        'Listings show an age, so your birth year tells you apart from people with the same name.' +
        (yearSites.length
          ? ` ${listNames(yearSites)} also won’t remove a listing without it. Of all the sites and brokers, only ${yearSites.length === 1 ? 'that one gets' : 'those get'} it, and only the year. The AI model that fills that form sees it too.${ageSearch.length ? ` ${listNames(ageSearch)} ${ageSearch.length === 1 ? 'gets' : 'get'} your age, not the year, typed into the search.` : ''}`
          : ' It is not sent to any broker or site.'),
      usedFor: ['matching', ...(ageSearch.length ? (['search'] as const) : []), ...(yearSites.length ? (['opt_out_forms'] as const) : [])],
      sentTo: [
        ...(yearSites.length ? [`${listNames(yearSites)}, whose opt-out requires it`] : []),
        ...(ageSearch.length ? [`${listNames(ageSearch)}, as an age in the search`] : []),
        ...(yearSites.length || ageSearch.length ? [AI_FOR_SITE] : []),
      ],
      sites: [...yearSites, ...ageSearch],
      required: false,
      withoutIt: yearSites.length ? `Your agent asks you about more listings, and ${listNames(yearSites)} can’t remove you until you add it.` : 'Your agent asks you about more listings.',
    }),
    birthDate: f({
      id: 'birthDate',
      label: 'Date of birth',
      why: dateSites.length
        ? `${listNames(dateSites)} won’t remove a listing without your full date of birth. Of all the sites and brokers, only ${dateSites.length === 1 ? 'that one gets' : 'those get'} it. The AI model that fills that form sees it too.`
        : 'No site needs your full date of birth today, so Sepia does not use it.',
      usedFor: dateSites.length ? ['opt_out_forms'] : [],
      sentTo: dateSites.length ? [`${listNames(dateSites)}, whose opt-out requires it`, AI_FOR_SITE] : [],
      sites: dateSites,
      required: false,
      withoutIt: dateSites.length ? `${listNames(dateSites)} can’t remove you until you add it. Nothing else changes.` : 'Nothing changes.',
    }),
    inviteEmail: f({
      id: 'inviteEmail',
      label: 'Their email',
      why: 'Sepia emails this person one invitation to join your household. They sign in and set up their own profile.',
      usedFor: ['invitation'],
      sentTo: ['Only that address, from Sepia'],
      required: true,
      withoutIt: 'Sepia cannot invite them.',
      storage: 'Encrypted before it is stored. Deleted once they accept, if you revoke the invitation, or with your account.',
    }),
    productUpdates: f({
      id: 'productUpdates',
      label: 'Product updates',
      why: 'Only if you tick the box: an occasional email about what Sepia can do for you, sent to your sign-in email. It is off unless you turn it on, and every email has a one-click unsubscribe.',
      usedFor: ['product_updates'],
      sentTo: ['Your sign-in email only, from news.sepiaprivacy.com via Postmark. Never shared'],
      required: false,
      withoutIt: 'You get no product email. Sign-in links and news about your own requests still arrive.',
      storage: 'Kept as proof of your choice: when and where you made it and the wording you saw. Encrypted where it holds your IP address and browser. In your data export; deleted with your account.',
    }),
    waitlistEmail: f({
      id: 'waitlistEmail',
      label: 'Waitlist email',
      why: 'Kept so we can email you when Sepia opens. It is never sent to brokers.',
      usedFor: ['waitlist'],
      sentTo: [],
      required: true,
      withoutIt: 'Sepia cannot tell you when it opens.',
      storage: 'Encrypted before it is stored. Deleted when you ask (privacy@sepiaprivacy.com), or with your account.',
    }),
  }
}

/** What a web search may be made of (web-query.ts), and how each is written there. */
const IN_WEB_SEARCH: Partial<Record<PersonalFieldId, string>> = { legalName: '', place: '', otherNames: '', pastCities: '', relatives: '', birthYear: ', as an age' }

/** The disclosure where search engines are asked about a person: they receive some fields too, until that person turns it off. */
export function withSearchEngines(d: FieldDisclosure, engines: readonly string[]): FieldDisclosure {
  const how = IN_WEB_SEARCH[d.id]
  return !engines.length || how === undefined ? d : { ...d, usedFor: [...d.usedFor, 'web_search'], sentTo: [...d.sentTo, `${listNames(engines)}${how}, unless you turn that off`] }
}

/** The short line shown under a field or group: what it is used for, and who receives it. */
export function disclosureLine(d: FieldDisclosure): { usedFor: string; sentTo: string } {
  const uses = d.usedFor.map((u) => FIELD_USE_LABEL[u])
  return {
    usedFor: uses.length ? `Used for ${listNames(uses)}` : 'Not used today',
    sentTo: d.sentTo.length ? `Sent to ${d.sentTo.map(lowerGeneric).join('; ')}` : 'Not sent to a data broker or a people-search site',
  }
}

/** Several fields shown as one group (one line under the group). */
export function groupDisclosure(ds: readonly FieldDisclosure[]): FieldDisclosure {
  const uniq = <T>(xs: T[]) => [...new Set(xs)]
  const first = ds[0]!
  return {
    ...first,
    label: listNames(ds.map((d) => d.label.toLowerCase())).replace(/^./, (c) => c.toUpperCase()),
    why: ds.map((d) => d.why).join(' '),
    usedFor: uniq(ds.flatMap((d) => d.usedFor)),
    sentTo: uniq(ds.flatMap((d) => d.sentTo)),
    sites: uniq(ds.flatMap((d) => d.sites)),
    required: ds.some((d) => d.required),
    withoutIt: uniq(ds.map((d) => d.withoutIt)).join(' '),
    storage: groupStorage(ds),
  }
}

/**
 * One storage text for a group. Sentences every field shares are said once. A sentence only some fields have (one is
 * encrypted, another is not) is said first and names the fields it is true for, so the group never claims for all
 * what holds for some.
 */
function groupStorage(ds: readonly FieldDisclosure[]): string {
  const parts = ds.map((d) => d.storage.split(/(?<=\.)\s+/))
  const shared: string[] = []
  // Sentences that hold for only some fields, keyed by which fields.
  const some = new Map<string, string[]>()
  for (const s of new Set(parts.flat())) {
    const who = ds.filter((_, i) => parts[i]!.includes(s))
    if (who.length === ds.length) shared.push(s)
    else {
      const key = listNames(who.map((d) => d.label.toLowerCase())).replace(/^./, (c) => c.toUpperCase())
      some.set(key, [...(some.get(key) ?? []), s])
    }
  }
  const named = [...some].map(([who, said]) => `${who}: ${said.join(' ').replace(/^./, (c) => c.toLowerCase())}`)
  return [...named, ...shared].join(' ')
}

/** "Every data broker…" reads "Sent to every data broker…"; a site's name keeps its capital. */
const lowerGeneric = (s: string) => (/^(Every|Only|People-search|Your|The) /.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s)

/** The birth detail a site's opt-out still needs from this person, or null when it has what it requires. */
export function missingBirthDetail(site: { formRequires?: readonly FormRequirement[] }, have: { birthYear?: number | null; birthDate?: string | null }): BirthDetail | null {
  const req = site.formRequires ?? []
  if (req.includes('birthDate') && !have.birthDate) return 'birthDate'
  if (req.includes('birthYear') && !have.birthYear && !have.birthDate) return 'birthYear'
  return null
}

/**
 * The birth values an opt-out form may receive, at exactly the precision the site requires: the year alone when the
 * year suffices; the full date (and its parts, for forms that split it) only for a site that requires the full date.
 * Nothing for a site that requires neither.
 */
export function birthValues(site: { formRequires?: readonly FormRequirement[] }, have: { birthYear?: number | null; birthDate?: string | null }): Record<string, string> {
  const req = site.formRequires ?? []
  const date = have.birthDate && /^\d{4}-\d{2}-\d{2}$/.test(have.birthDate) ? have.birthDate : null
  if (req.includes('birthDate') && date) {
    const [y, m, d] = date.split('-') as [string, string, string]
    return { dateOfBirth: `${m}/${d}/${y}`, dateOfBirthIso: date, birthYear: y, birthMonth: m, birthDay: d }
  }
  if (req.includes('birthYear')) {
    const year = date ? Number(date.slice(0, 4)) : have.birthYear
    if (year) return { birthYear: String(year) }
  }
  return {}
}

/** A YYYY-MM-DD date that exists and is not in the future (or before 1900). */
export function validBirthDate(s: string, now = Date.now()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(`${s}T00:00:00Z`)
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) return false
  return Number(s.slice(0, 4)) >= 1900 && t <= now
}
