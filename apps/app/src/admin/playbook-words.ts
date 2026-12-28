import { type NUANCE_ABOUT, type PlaybookFactInput, type PlaybookField, type PlaybookValue } from '@sepia/contracts'
import { playbookSlot, type FormProvider } from '@sepia/core'

// What the owner types about a company, read by plain rules, and shown back in our own words before anything is saved. What no rule
// understands is kept as a note in the owner's words. The server checks every value again.

export type Told = PlaybookFactInput & { /** The sentence it was read from. */ from: string }

const ADDRESS = /https?:\/\/[^\s<>"')]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"')]*)?/gi
const MAILBOX = /[a-z0-9][a-z0-9._+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi
const NOT = /\b(?:not|no|never|without|nobody|nothing|cannot|stopped|neither)\b|n['’]t\b/i
const GONE = /\b(?:dead|gone|bounce[sd]?|closed|broken|stopped working|no longer (?:works?|exists?|there|valid|in use)|(?:does|do|did|is|are) ?(?:not|n['’]t) (?:work|exist|there|valid|in use)\w*|(?:does|is)n['’]t (?:work|exist|there|valid)\w*|wrong)\b/i
const FORM = /\b(?:web ?)?forms?\b/i
const MAIL = /\b(?:e-?mails?|letters?|mail|mailbox)\b/i
const WANTS = /\b(?:wants?|prefers?|insists? on|asks? for (?:requests )?(?:through|by|via)|only (?:takes?|accepts?|answers?|through|by|via)|(?:takes?|accepts?|answers?) (?:requests )?only)\b/i

const FIELDS: [RegExp, PlaybookField][] = [
  [/\b(?:date of birth|birth ?da(?:te|y))\b/i, 'birth_date'], [/\b(?:year of birth|birth ?year)\b/i, 'birth_year'], [/\bfirst name\b/i, 'first_name'], [/\b(?:last name|surname)\b/i, 'last_name'], [/\b(?:full|legal) name\b/i, 'full_name'],
  [/\b(?:phone|telephone)(?: number)?\b/i, 'phone'], [/\b(?:street|home|postal|mailing) address\b/i, 'street_address'], [/\b(?:zip|postal|post) ?code\b|\bzip\b/i, 'postal_code'], [/\bcity\b/i, 'city'], [/\bstate\b/i, 'state'], [/\bcountry\b/i, 'country'],
  [/\b(?:link|address|url) (?:of|to) (?:the|a|their|each) (?:listing|record|profile)\b|\blisting (?:link|url|address)\b/i, 'listing_url'], [/\be-?mail(?: address)?\b/i, 'email'], [/\b(?:payment|credit card|fee)\b/i, 'payment'], [/\bsocial security\b|\bssn\b/i, 'id_number'],
]
const PROVIDERS: Record<Exclude<FormProvider, 'own' | 'privacy_center'>, RegExp> = { onetrust: /\bone ?trust\b/i, trustarc: /\btrust ?arc\b/i, transcend: /\btranscend\b/i, ketch: /\bketch\b/i, osano: /\bosano\b/i }
const ABOUT: [RegExp, (typeof NUANCE_ABOUT)[number]][] = [[/\b(?:id|identity|proof)\b/i, 'identity'], [/\b(?:confirm\w*|link)\b/i, 'confirmation'], [FORM, 'form'], [/\b(?:days?|weeks?|months?|slow|fast|late)\b/i, 'timing'], [/\b(?:repl(?:y|ies)|answers?)\b/i, 'reply'], [MAIL, 'channel']]

/** Sentences, without cutting an address at its dots. */
const sentences = (text: string) => text.split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean)
const bare = (s: string) => s.replace(/[.,;:!?]+$/, '')

export const asNote = (from: string): Told => ({ kind: 'nuance', value: { about: ABOUT.find(([re]) => re.test(from))?.[1] ?? 'other', text: from.replace(/[’]/g, "'").replace(/\s+/g, ' ').trim() }, from })

function readOne(from: string): Told[] {
  const as = (kind: Told['kind'], value: Told['value']): Told[] => [{ kind, value, from }]
  const mailboxes = (from.match(MAILBOX) ?? []).map((m) => bare(m).toLowerCase())
  const urls = (from.replace(MAILBOX, ' ').match(ADDRESS) ?? []).map(bare)
  const words = from.replace(MAILBOX, ' ').replace(ADDRESS, ' ')
  const [not, gone] = [NOT.test(words), GONE.test(words)]
  if (mailboxes.length + urls.length > 1) return [asNote(from)]
  if (mailboxes[0]) return gone ? as('dead_address', { address: mailboxes[0] }) : not ? [asNote(from)] : as('contact_email', { email: mailboxes[0] })
  if (urls[0]) {
    const url = urls[0].replace(/^http:/i, 'https:').replace(/^(?!https:)/i, 'https://')
    if (gone) return as('dead_address', { address: url })
    if (not) return [asNote(from)]
    if (/\blinks?\b/i.test(words) && /\b(?:lead|go|come|point)s?\b/i.test(words)) return as('confirmation_domain', { domain: new URL(url).hostname })
    return /\bprivacy (?:page|policy|notice)\b/i.test(words) && !FORM.test(words) ? as('privacy_page', { url }) : as('form_address', { url })
  }
  const days = /\b(\d{1,3}) (business |working )?(day|week|month)s?\b/i.exec(words)
  // A number or a doubt changes what a sentence says: then it is more than one of the fixed facts.
  if (/\b(?:sometimes|often|usually|mostly|may|might|if|when|unless|after|before|at night|except|because|but)\b/i.test(words)) return [asNote(from)]
  if (days && !not && /\b(?:takes?|within|in|needs?)\b/i.test(words)) {
    const n = Number(days[1]) * (days[3]!.toLowerCase() === 'day' ? (days[2] ? 7 / 5 : 1) : days[3]!.toLowerCase() === 'week' ? 7 : 30)
    return as('usual_days', { step: /\b(?:answers?|repl(?:y|ies)|acknowledg\w*|confirms?)\b/i.test(words) ? 'acknowledge' : 'delete', days: Math.round(n) })
  }
  if (days) return [asNote(from)]
  if (/\b(?:captcha|human check|robot)\b/i.test(words)) return as('human_check', { present: !not })
  if (/\b(?:confirm\w*|verif\w*)\b/i.test(words)) {
    if (/\b(?:phone|call)\b/i.test(words)) return not ? [asNote(from)] : as('confirmation', { by: 'phone' })
    if (/\b(?:link|e-?mail)\b/i.test(words)) return not ? [asNote(from)] : as('confirmation', { by: 'email_link' })
    return not ? as('confirmation', { by: 'none' }) : [asNote(from)]
  }
  if (/\b(?:accounts?|sign(?:ing)? ?up)\b/i.test(words)) return as('account_needed', { needed: !not })
  if (/\bid\b|\b(?:passport|driver['’]?s licen[cs]e|proof of (?:identity|id)|identity document)\b/i.test(words)) return as('identity_demanded', { demanded: !not })
  const provider = (Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[]).find((p) => PROVIDERS[p].test(words))
  if (provider) return not ? [asNote(from)] : as('form_provider', { provider })
  const [form, mail] = [FORM.test(words), MAIL.test(words)]
  if (WANTS.test(words) && !not && form !== mail && !FIELDS.some(([re, f]) => f !== 'email' && re.test(words))) return as('preferred_channel', { channel: form ? 'form' : 'email' })
  if (gone && form !== mail) return as('channel', { channel: form ? 'form' : 'email', works: false })
  if (mail && !form && /\b(?:ignores?|(?:not|n['’]t|no longer) (?:answer|take|accept|read)s?)\b/i.test(words)) return as('channel', { channel: 'email', works: false })
  if (!not && form !== mail && /\b(?:works?|goes through|go through|get through|gets through)\b/i.test(words)) return as('channel', { channel: form ? 'form' : 'email', works: true })
  if (!not && /\b(?:asks?|requires?|needs?|wants?)\b/i.test(words)) {
    const asked = FIELDS.filter(([re]) => re.test(words)).slice(0, 5)
    if (asked.length) return asked.map(([, field]) => ({ kind: 'field' as const, value: { field, required: !/\boptional\w*\b/i.test(words) }, from }))
  }
  return [asNote(from)]
}

/** What was typed, as facts: one for a sentence, more where it names several fields of a form. */
export function understand(text: string): Told[] {
  const all = sentences(text).flatMap(readOne)
  return all.filter((t, i) => all.findIndex((x) => x.kind === t.kind && JSON.stringify(x.value) === JSON.stringify(t.value)) === i)
}

/** At most so many are taken at once (AdminPlaybookTellInput). */
export const AT_ONCE = 5

/** Facts there are now that this one takes the place of. */
export function replaces<T extends { kind: string; value: PlaybookValue; standing: string }>(told: Pick<Told, 'kind' | 'value'>, facts: readonly T[]): T[] {
  const slot = playbookSlot(told.kind, told.value)
  return facts.filter((f) => f.kind === told.kind && f.standing !== 'retired' && !sameValue(f.value, told.value) && (slot ? playbookSlot(told.kind, { ...f.value }) === slot : told.kind === 'contact_email'))
}
const sameValue = (a: object, b: object) => Object.entries(a).every(([k, v]) => (b as Record<string, unknown>)[k] === v)
