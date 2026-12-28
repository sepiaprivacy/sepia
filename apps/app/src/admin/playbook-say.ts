import type { AdminPlaybook, AdminPlaybookCompany, PlaybookApproach, PlaybookChange, PlaybookFact, PlaybookGlance, PlaybookRecipe, PlaybookTally, PlaybookValue } from '@sepia/contracts'
import { planText, waitsForOwner } from '@sepia/contracts'
import { LAWS, routeOf, type FormProvider, type PlaybookKind } from '@sepia/core'
import type { Said } from './say'
import type { Line } from './timeline'
import { capital, count, date, listed, nf, plain, startOfDay, times } from './words'

// What the playbook says about a company, as sentences (docs/admin.md "Playbook"). From the data and nothing else.

const said = (lead: string, ...more: (string | null | undefined | false)[]): Said => ({ lead, more: more.filter(Boolean).join(' ') })
const isSite = (key: string) => key.startsWith('ps:')
export const bareUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')

// ───────────── one fact ─────────────

const FIELD: Record<PlaybookValue<'field'>['field'], string> = {
  full_name: 'the full name', first_name: 'the first name', last_name: 'the last name', email: 'an email address', other_emails: 'other email addresses', city: 'the city', state: 'the state', country: 'the country', postal_code: 'the postal code', street_address: 'the street address', phone: 'a phone number', birth_year: 'the birth year', birth_date: 'the date of birth',
  listing_url: 'the link to the listing', request_type: 'the kind of request', request_text: 'the request in words', reference: 'a reference', submitter_role: 'who is asking', id_document: 'an ID', id_number: 'an ID number', authorization_document: 'a signed authorization', account: 'an account', payment: 'a payment', other: 'something else',
}
const PROVIDER: Record<Exclude<FormProvider, 'own'>, string> = { onetrust: 'OneTrust', trustarc: 'TrustArc', transcend: 'Transcend', ketch: 'Ketch', osano: 'Osano', privacy_center: 'privacy-center.org' }

type Known = { kind: PlaybookKind; value: object }
/** A fact as a sentence about the company. `nameOf`: what another company is called. */
export function factSays(f: Known, nameOf: (key: string) => string = (k) => k): string {
  const v = <K extends PlaybookKind>() => f.value as PlaybookValue<K>
  switch (f.kind) {
    case 'channel': { const { channel, works } = v<'channel'>(); return channel === 'email' ? (works ? 'It answers letters.' : 'Letters get nowhere there.') : works ? 'Its form takes our requests.' : 'Its form does not work for us.' }
    case 'preferred_channel': return v<'preferred_channel'>().channel === 'form' ? 'It wants requests through its form.' : 'It wants requests by email.'
    case 'contact_email': return `It takes letters at ${v<'contact_email'>().email}.`
    case 'privacy_page': return `Its privacy page is at ${bareUrl(v<'privacy_page'>().url)}.`
    case 'form_address': return `Its form is at ${bareUrl(v<'form_address'>().url)}.`
    case 'form_provider': { const p = v<'form_provider'>().provider; return p === 'own' ? 'The form is its own.' : `${PROVIDER[p]} runs its form.` }
    case 'field': { const { field, required } = v<'field'>(); return `The form ${required ? 'insists on' : 'has a place for'} ${FIELD[field]}.` }
    case 'confirmation': return { email_link: 'It sends a link by email that has to be opened.', phone: 'It wants to confirm by phone.', none: 'It asks for no confirmation.' }[v<'confirmation'>().by]
    case 'confirmation_domain': return `The links it sends lead to ${v<'confirmation_domain'>().domain}.`
    case 'human_check': return v<'human_check'>().present ? 'Its form asks for a human check.' : 'Its form asks for no human check.'
    case 'account_needed': return v<'account_needed'>().needed ? 'It wants an account first.' : 'It needs no account.'
    case 'identity_demanded': return v<'identity_demanded'>().demanded ? 'It wants proof of identity.' : 'It wants no proof of identity.'
    case 'usual_days': { const { step, days } = v<'usual_days'>(); return `By its own word it takes ${count(days, 'day')} to ${step === 'delete' ? 'delete' : 'answer'}.` }
    case 'covers': return `One request there also covers ${nameOf(v<'covers'>().subject)}.`
    case 'dead_address': return `${bareUrl(v<'dead_address'>().address)} no longer works.`
    case 'nuance': return v<'nuance'>().text.replace(/([^.!?;:])$/, '$1.')
  }
}

/** Where a fact comes from, and what spoke against it. */
export function fromWhere(f: PlaybookFact, now = Date.now()): string {
  const cases = f.customers ? `${count(f.customers, 'customer')}’s ${f.customers === 1 ? 'case' : 'cases'}`.replace(/customers’s/, 'customers’') : ''
  const from = [f.sources.includes('staff') && 'you', f.sources.includes('catalog') && (isSite(f.subject) ? 'our list of sites' : 'the public register'), f.sources.includes('research') && `a public page${f.readAt === null ? '' : `, read on ${date(f.readAt, now)}`}`, cases].filter((x): x is string => !!x)
  return [`From ${from.length ? listed(from) : 'another install'}.`, f.contradicted ? `Found otherwise ${times(f.contradicted)}.` : '', f.stale && f.standing === 'trusted' ? `Last seen ${date(f.lastSeenAt, now)}, so it should be read again.` : ''].filter(Boolean).join(' ')
}

/** What a proposal would change, and why it waits. `alone`: on the company’s own page, which has named it. */
export function waitSays(f: PlaybookFact, name: string, alone = false, now = Date.now()): { what: string; why: string; yes: string; sure: string | null } {
  const from = fromWhere(f, now)
  if (f.kind === 'contact_email') {
    const { email } = f.value as PlaybookValue<'contact_email'>
    return { what: `${name} may take letters at ${email}.`, why: `${from} ${f.sources.includes('research') ? 'We write there once it has answered a customer from that address, or once you say yes.' : 'Mail alone never changes where letters go, so you decide.'}`, yes: 'Write to it there', sure: `Every new letter to ${name} will go to ${email}.` }
  }
  return { what: `${alone ? '' : `${name}: `}${f.kind === 'nuance' ? `“${factSays(f)}”` : factSays(f)}`, why: `${from} The agents read it once ${f.customers ? 'another customer’s case' : 'two customers’ cases'} ${f.customers ? 'shows' : 'show'} it too, or once you say yes.`, yes: 'Yes, use it', sure: null }
}

// ───────────── how requests ended ─────────────

const days = (n: number) => (n < 1 ? 'on the same day' : n === 1 ? 'in about a day' : `in about ${nf(n)} days`)

/** "Deleted 8 of 10, refused 1 and never answered 1." */
export function endedSaid(t: PlaybookTally, site = false): string {
  const n = (k: keyof PlaybookTally['results']) => t.results[k] ?? 0
  const did = site ? 'took down' : 'deleted'
  if (t.total === 1) {
    const how = { deleted: `${did} the one it was asked for`, no_record: 'had no record of the one it was asked about', opted_out: 'only stopped the sale for the one it was asked for', refused: 'refused the one request', silent: 'never answered the one request', not_a_broker: 'said that it is no broker', bounced: 'did not get the one letter', stuck: 'did not get to the end of the one request' }
    return `${capital(how[(Object.keys(how) as (keyof typeof how)[]).find((k) => n(k)) ?? 'stuck'])}.`
  }
  const rest = [n('no_record') && `had no record for ${nf(n('no_record'))}`, n('opted_out') && `only stopped the sale for ${nf(n('opted_out'))}`, n('refused') && `refused ${nf(n('refused'))}`, n('silent') && `never answered ${nf(n('silent'))}`, n('not_a_broker') && `said ${times(n('not_a_broker'))} that it is no broker`].filter((x): x is string => !!x)
  const first = n('deleted') === t.total ? `${did} all ${nf(t.total)}` : `${did} ${n('deleted') ? nf(n('deleted')) : 'none'} of ${nf(t.total)}`
  if (n('bounced') === t.total) return `All ${nf(t.total)} letters came back.`
  if (n('stuck') === t.total) return `We could not finish any of ${nf(t.total)}.`
  const ours = [n('bounced') && `${count(n('bounced'), 'letter')} came back.`, n('stuck') && `We could not finish ${nf(n('stuck'))}.`].filter(Boolean)
  return [`${capital(listed([first, ...rest]))}.`, ...ours].join(' ')
}

const answered = (t: PlaybookTally) => t.total - (t.results.silent ?? 0) - (t.results.bounced ?? 0) - (t.results.stuck ?? 0)

/** How it answers, without its name: "answers by email in about 6 days". */
function answers(t: PlaybookTally & { by: 'email' | 'form' }, site: boolean): string {
  if (site) return t.results.deleted ? `takes a listing down${t.daysToEnd === null ? '' : ` ${days(t.daysToEnd)}`}` : 'has not taken a listing down yet'
  if (!answered(t)) return (t.results.bounced ?? 0) > (t.results.silent ?? 0) ? 'does not get our letters' : 'has never answered'
  return `answers ${t.by === 'email' ? 'by email' : 'through its form'}${t.daysToAnswer === null ? '' : ` ${days(t.daysToAnswer)}`}`
}
const forTheRest = (g: Pick<PlaybookGlance, 'outcomes' | 'wantsForm'>) => g.wantsForm && g.outcomes?.by === 'email' && ((g.outcomes.results.deleted ?? 0) < g.outcomes.total ? 'Wants its form for the rest.' : 'Would like its form better.')

/** One company in a line: "Answers by email in about 6 days. Deleted 8 of 10. Wants its form for the rest." */
export function glanceSaid(g: PlaybookGlance): string {
  if (!g.outcomes) return g.reach ? 'Not asked to the end yet.' : 'We do not know how to reach it.'
  return [`${capital(answers(g.outcomes, isSite(g.subject)))}.`, endedSaid(g.outcomes, isSite(g.subject)), forTheRest(g)].filter(Boolean).join(' ')
}

// ───────────── all companies ─────────────

export function playbookSaid(d: AdminPlaybook): Said {
  if (!d.on) return said('The playbook is off.', 'Every agent starts from the public register alone, and nothing is learned. PLAYBOOK=on on the server turns it on.')
  const reach = d.companies.filter((c) => c.reach).length
  const asked = d.companies.filter((c) => c.outcomes)
  const total = asked.reduce((n, c) => n + c.outcomes!.total, 0)
  const know = reach ? `We know how to reach ${count(reach, 'company', 'companies')}.` : 'We do not know how to reach anybody yet.'
  const learned = !total ? 'No request has ended yet, so all of it comes from public registers and the companies’ own pages.' : `${count(total, 'request')} to ${asked.length === 1 ? 'one' : nf(asked.length)} of them ${total === 1 ? 'has' : 'have'} ended, and that is where we learned how they answer.`
  const off = !d.learning && 'Customers’ cases add nothing, because PLAYBOOK_LEARN is off.'
  return d.waitingTotal ? said(`${count(d.waitingTotal, 'thing')} ${d.waitingTotal === 1 ? 'waits' : 'wait'} for your word.`, know, learned, off) : said(know, learned, off)
}

const WORST = ['no_way', 'doubt', 'poor'] as const
/** Companies where what we know does not carry us, the worst first. */
export const weakOnes = (d: AdminPlaybook) => d.companies.filter((c) => c.weak).sort((a, b) => WORST.indexOf(a.weak!) - WORST.indexOf(b.weak!) || (b.outcomes?.total ?? 0) - (a.outcomes?.total ?? 0))
export const weakSaid = (g: PlaybookGlance): string => ({ no_way: 'Its mailbox is dead, and we know no other way.', doubt: 'Cases contradict something we thought we knew.', poor: g.outcomes ? glanceSaid(g) : 'Most requests end badly.' })[g.weak!]
/** Those that answered for requests, the most asked first. The weak ones have a part of their own. */
export const askedOnes = (d: AdminPlaybook) => d.companies.filter((c) => c.outcomes && !c.weak).sort((a, b) => b.outcomes!.total - a.outcomes!.total)

export function findCompanies(d: AdminPlaybook, q: string): PlaybookGlance[] {
  const text = q.trim().toLowerCase()
  const at = (c: PlaybookGlance) => c.name.toLowerCase().indexOf(text)
  return text ? d.companies.filter((c) => at(c) >= 0 || c.subject.includes(text)).sort((a, b) => Number(at(a) !== 0) - Number(at(b) !== 0)) : []
}

/** For whoever reads the pages again: what is old, and how to bring it back in. */
export const oldCopy = (d: AdminPlaybook): string =>
  ['Read these facts again on the companies’ own public pages, and write down only what the page says (docs/playbook.md "Researched facts"):', ...d.old.map((f) => `${f.subject} ${f.kind} ${JSON.stringify(f.value)}, last seen ${new Date(f.lastSeenAt).toISOString().slice(0, 10)}${f.page ? `, ${f.page}` : ''}`), 'Then: pnpm --filter @sepia/api playbook import <file.json>'].join('\n')

// ───────────── one company ─────────────

const trusted = (c: AdminPlaybookCompany, kind: PlaybookKind) => c.entry.facts.filter((f) => f.kind === kind && f.standing === 'trusted')
const route = (c: AdminPlaybookCompany) => routeOf(c.entry.facts.filter((f) => f.standing === 'trusted').map((f) => ({ kind: f.kind, value: { ...f.value } })))
const liveForms = (c: AdminPlaybookCompany) => c.recipes.filter((r) => r.status === 'live')

export function glanceOf(c: AdminPlaybookCompany): PlaybookGlance {
  const { byChannel, ...all } = c.entry.outcomes
  const r = route(c)
  const wants = trusted(c, 'preferred_channel')[0]?.value as PlaybookValue<'preferred_channel'> | undefined
  return { subject: c.entry.subject, name: c.name, reach: !!(r.email ?? r.formUrl) || trusted(c, 'privacy_page').length > 0, outcomes: all.total ? { ...all, by: (byChannel.email?.total ?? 0) >= (byChannel.form?.total ?? 0) ? 'email' : 'form' } : null, wantsForm: wants?.channel === 'form' || r.emailWorks === false, weak: null }
}

export function companySaid(c: AdminPlaybookCompany): Said {
  const g = glanceOf(c)
  const o = g.outcomes
  if (!o) return said(`No request to ${c.name} has ended yet.`, c.entry.facts.some((f) => f.standing === 'trusted') ? 'What is here comes from what is public.' : 'Nothing is known about it yet.')
  return said(`${c.name} ${answers(o, isSite(c.key))}.`, endedSaid(o, isSite(c.key)), forTheRest(g))
}

/** A sentence with an address in it to open. */
export interface Way {
  text: string
  link?: { url: string; label: string }
}

/** How to reach it, best way first. */
export function reachSaid(c: AdminPlaybookCompany): Way[] {
  const r = route(c)
  const site = isSite(c.key)
  const out: Way[] = []
  const dead = trusted(c, 'contact_email').map((f) => (f.value as PlaybookValue<'contact_email'>).email)
  const nowhere = r.emailDead || r.emailWorks === false
  if (r.emailDead) out.push({ text: `Letters to ${listed(dead)} came back or lead nowhere, so none go there.` })
  else if (r.email) out.push({ text: r.emailWorks === false ? `It has a mailbox, ${r.email}, but letters get nowhere there.` : `Letters go to ${r.email}.` })
  else if (!site) out.push({ text: 'We know no mailbox for it.' })
  const fields = (required: boolean) => trusted(c, 'field').map((f) => f.value as PlaybookValue<'field'>).filter((v) => v.required === required).map((v) => FIELD[v.field])
  if (r.formUrl) {
    const must = fields(true)
    const provider = (trusted(c, 'form_provider')[0]?.value as PlaybookValue<'form_provider'> | undefined)?.provider
    out.push({ text: [site ? 'Removals go through its form.' : nowhere ? 'New requests go through its form at once.' : r.email ? 'It has a form too.' : 'Requests go through its form.', provider && provider !== 'own' ? `${PROVIDER[provider]} runs it.` : '', must.length ? `It insists on ${listed(must)}.` : '', r.formWorks === false ? 'It does not work for us.' : ''].filter(Boolean).join(' '), link: { url: r.formUrl, label: 'Open the form' } })
  } else if (!r.email) {
    const page = trusted(c, 'privacy_page')[0]
    if (page) out.push({ text: 'We know only its privacy page, and look for the form from there.', link: { url: (page.value as PlaybookValue<'privacy_page'>).url, label: 'Open the page' } })
  }
  const forms = liveForms(c)
  if (forms.length) {
    const sent = forms.reduce((n, f) => n + f.proven, 0)
    out.push({ text: `Code knows the steps of the form and sends it without AI. It has gone through ${times(sent)}${forms.some((f) => f.failed) ? ', and not the last time' : ''}.` })
  }
  return out
}

/** What can go wrong there. */
export function watchSaid(c: AdminPlaybookCompany): string[] {
  const has = (kind: PlaybookKind) => trusted(c, kind)[0]
  const yes = <K extends PlaybookKind>(kind: K, test: (v: PlaybookValue<K>) => boolean) => {
    const f = has(kind)
    return f && test(f.value as PlaybookValue<K>) ? [factSays(f)] : []
  }
  return [
    ...yes('identity_demanded', (v) => v.demanded),
    ...yes('human_check', (v) => v.present),
    ...yes('account_needed', (v) => v.needed),
    ...(c.entry.weRefuse.length ? [`It asks for ${listed(c.entry.weRefuse.map((w) => FIELD[w]))}, which Sepia gives nobody.`] : []),
    ...yes('confirmation', (v) => v.by !== 'none'),
    ...trusted(c, 'usual_days').map((f) => factSays(f)),
    ...trusted(c, 'nuance').map((f) => factSays(f)),
    ...c.entry.facts.filter((f) => f.standing === 'doubtful').map((f) => `In doubt: ${factSays(f)} Cases found it otherwise ${times(f.contradicted)}.`),
  ]
}

/** The same in the middle of a sentence. */
const didSaid = (t: PlaybookTally, site: boolean) => {
  const s = endedSaid(t, site)
  return `${/^(?:All|We) /.test(s) ? '' : 'it '}${s.charAt(0).toLowerCase()}${s.slice(1)}`
}
const LETTER: Record<string, string> = { request: 'After the first letter', reminder: 'After a reminder', final_notice: 'After the final notice' }
/** How requests ended by the way they went, the letter they reached and the law. Only where there are several. */
export function endedBy(c: AdminPlaybookCompany): string[] {
  const { byChannel, byLetter, byLaw } = c.entry.outcomes
  const several = (by: Record<string, PlaybookTally | undefined>, say: (k: string) => string) => (Object.keys(by).length > 1 ? Object.entries(by).map(([k, t]) => `${say(k)} ${didSaid(t!, isSite(c.key))}`) : [])
  return [
    ...several(byChannel, (k) => (k === 'email' ? 'Asked by letter,' : 'Asked through its form,')),
    ...several(Object.fromEntries(Object.keys(LETTER).flatMap((k) => (byLetter[k] ? [[k, byLetter[k]]] : []))), (k) => `${LETTER[k]},`),
    ...several(byLaw, (k) => `Under the law of ${Object.hasOwn(LAWS, k) ? LAWS[k as keyof typeof LAWS].place : k},`),
  ]
}

// ───────────── a better way ─────────────

const arm = (a: PlaybookApproach['tried']) => (a.n ? `${nf(a.points)} of ${nf(a.n)} ended well${a.days === null ? '' : `, ${days(a.days)}`}` : 'none has ended yet')
/** What the strategist proposed, how it does, and what it rests on. */
export function approachSaid(a: PlaybookApproach): { what: string; how: string; rests: string } {
  const now = { trial: 'One new request in five tries it. It is decided once at least ten households have tried it and their requests have had their full time.', in_use: 'Nine new requests in ten go this way.', returned: 'It was given up.', replaced: 'A better one took its place.', declined: 'It was stopped by hand.' }[a.status]
  const facts = a.evidence.filter((e) => e.startsWith('pbf_')).length
  const ended = a.evidence.length - facts
  return {
    what: a.says || planText(a.plan),
    how: `${now} With it, ${arm(a.tried)}. The usual way since then, ${arm(a.before)}.`,
    rests: `It rests on ${listed([ended && count(ended, 'ended request'), facts && count(facts, 'fact')].filter((x): x is string => !!x))}.`,
  }
}

export const formSaid = (r: PlaybookRecipe, now = Date.now()): string => `${r.says} It went through ${times(r.proven)}, last on ${date(r.provenAt, now)}.${r.failed ? ` It did not get through ${times(r.failed)} since${r.why ? ` (${plain(r.why)})` : ''}.` : ''}`

// ───────────── the history ─────────────

const END: Record<NonNullable<PlaybookApproach['ended']>, string> = { worse: 'It did worse than the usual way, so we went back', no_better: 'It did no better than the usual way, so we went back', too_long: 'It was on trial for a year without an answer, so we went back', not_possible: 'It was no longer possible', replaced: 'A better way took its place', declined: 'It was stopped by hand' }
const FROM: Record<string, string> = { reply: 'A reply showed', form: 'A form run showed', bounce: 'A letter that came back showed', research: 'Read on a public page', catalog: 'From what is public' }
/** So many facts from one source on one day are one line. */
const SAME_DAY = 3

function changeLine(h: PlaybookChange, me: string | null | undefined, nameOf: (key: string) => string): Line {
  const what = h.kind === 'recipe' ? 'The steps of its form are known.' : h.value ? factSays({ kind: h.kind, value: h.value }, nameOf) : null
  const who = h.who ? (h.who.toLowerCase() === me?.toLowerCase() ? 'You' : h.who) : 'Staff'
  const fact = what ? `“${what}”` : 'something that was erased since'
  const say = {
    added: h.source === 'staff' ? `${who} added: ${fact}` : `${FROM[h.source ?? ''] ?? 'New'}: ${fact}`,
    standing: h.after === 'trusted' ? `Counts from here on: ${fact}` : h.after === 'doubtful' ? `In doubt from here on: ${fact}` : h.after === 'retired' ? `Counts no longer: ${fact}` : `Waits for more to show it: ${fact}`,
    approved: `${who} approved: ${fact}`,
    declined: `${who} said no to: ${fact}`,
    corrected: `${who} replaced: ${fact}`,
    left_catalog: `No longer in the public register: ${fact}`,
    erased: `${who} erased something for good.`,
  }[h.what]
  return { at: h.at, say: [say], ...(h.reason ? { note: `“${h.reason.replace(/\.$/, '')}.”` } : {}) }
}

/** What changed, facts and ways together. */
export function historyLines(c: Pick<AdminPlaybookCompany, 'history' | 'approaches'>, me?: string | null, nameOf?: (key: string) => string): Line[] {
  const many = new Map<string, PlaybookChange[]>()
  const key = (h: PlaybookChange) => (h.what === 'added' && (h.source === 'catalog' || h.source === 'research') ? `${startOfDay(h.at)} ${h.source}` : null)
  for (const h of c.history) {
    const k = key(h)
    if (k) many.set(k, [...(many.get(k) ?? []), h])
  }
  const facts = c.history.flatMap((h): Line[] => {
    const same = many.get(key(h) ?? '')
    if (!same || same.length < SAME_DAY) return [changeLine(h, me, nameOf ?? ((k) => k))]
    return same[0] === h ? [{ at: h.at, say: [`${count(same.length, 'fact')} came from ${h.source === 'catalog' ? 'what is public' : 'its public pages'}.`] }] : []
  })
  const ways = c.approaches.flatMap((a): Line[] => {
    const way = `“${a.says || planText(a.plan)}”`
    return [{ at: a.createdAt, say: [`On trial: ${way}`] }, ...(a.usedAt === null ? [] : [{ at: a.usedAt, say: [`${a.approved ? 'Taken into use by hand' : 'It did better, so it is used'}: ${way}`] }]), ...(a.endedAt === null || !a.ended ? [] : [{ at: a.endedAt, say: [`${END[a.ended]}: ${way}`] }])]
  })
  return [...facts, ...ways].sort((a, b) => b.at - a.at)
}

/** What waits for the owner here. */
export const waitingHere = (c: AdminPlaybookCompany) => c.entry.facts.filter(waitsForOwner)
/** On record and not among the above: seen in one case so far. */
export const seenOnce = (c: AdminPlaybookCompany) => c.entry.facts.filter((f) => f.standing === 'proposed' && !waitsForOwner(f))
