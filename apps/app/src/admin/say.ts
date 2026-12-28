import type { AdminAgent, AdminCustomer, AdminCustomerDetail, AdminCustomers, AdminLetters, AdminMoney, AdminOverview, AdminPageHealth, AdminSite, AdminSiteDetail, AdminSites, AdminWorkState } from '@sepia/contracts'
import { brokeLately, inTrouble, isBad, isKnown, isProven, neverTried, why } from './sites'
import type { Need } from './needs'
import { ago, capital, count, date, isLong, listed, mostlyRefused, next, nf, PLAN, plain, span, startOfDay, STORE, times, usd } from './words'

// The sentences the panel answers with, from the data and nothing else. Every page opens with one of them (docs/admin.md).

/** `lead` answers the page's question. `more`: what belongs right beside it, quieter. */
export interface Said {
  lead: string
  more: string
}
const said = (lead: string, ...more: (string | null | undefined | false)[]): Said => ({ lead, more: more.filter(Boolean).join(' ') })

// ───────────── today ─────────────

const people = (sites: readonly AdminSite[]) => sites.filter((s) => s.kind === 'people_search')

/** How the sites do, in a sentence. `brief`: only what is new, for a day with worse to say. */
export function sitesInShort(sites: readonly AdminSite[], now = Date.now(), brief = false): string {
  const tried = people(sites).filter((s) => isKnown(s) || isKnown(s.optOut))
  const bad = tried.filter(inTrouble)
  const fresh = bad.filter((s) => brokeLately(s, now)).length
  const old = bad.length - fresh
  const all = tried.length
  const some = `of ${count(all, 'site')}`
  const forms = sites.filter((s) => s.kind === 'broker_form' && isKnown(s))
  const badForms = forms.filter(isBad).length
  if (brief) return fresh ? `${nf(fresh)} ${some} stopped working since yesterday.` : ''
  const one = tried.every((s) => isProven(s) || isProven(s.optOut)) ? ['The one site we have tried works.', `All ${nf(all)} sites we have tried work.`] : ['The one site we have checked opens for us.', `All ${nf(all)} sites we have checked open for us.`]
  const site = !all ? 'No site has been tried yet.' : !bad.length ? one[all === 1 ? 0 : 1]! : !fresh ? `${nf(old)} ${some} ${old === 1 ? 'has' : 'have'} a problem.` : `${nf(fresh)} ${some} stopped working since yesterday${old ? `, and ${nf(old)} had a problem before that` : ''}.`
  return badForms ? `${site} ${nf(badForms)} of ${count(forms.length, 'broker form')} ${badForms === 1 ? 'does' : 'do'} not work.` : site
}

/** The worst thing first, by its name. */
export function todaySaid(o: { needs: readonly Need[]; stop: Said | null; letters: AdminLetters['state']; sites: AdminSites['sites'] | null; now: number }): Said {
  const held = o.letters === 'held'
  const [worst, ...others] = o.needs
  const short = (brief?: boolean) => o.sites && sitesInShort(o.sites, o.now, brief)
  if (worst) return said(worst.what, held && 'Letters are on hold.', others.length > 0 && `${count(others.length, 'more thing')} ${others.length === 1 ? 'needs' : 'need'} you.`, short(true))
  if (held) return said('Letters are on hold.', 'Nothing else needs you.', short())
  if (o.stop) return said(o.stop.lead, o.stop.more, short())
  const down = o.sites?.some((s) => isBad(s) || isBad(s.optOut))
  return said(down ? 'Nothing needs you.' : 'Everything is running.', short())
}

/** What was done today, in one line. Only what is not nothing. */
export function didToday(o: Pick<AdminOverview, 'today' | 'letters'>, sites: readonly AdminSite[], now = Date.now()): string {
  const { searches, forms, requestsDone, listingsGone, signUps, audits } = o.today
  const start = startOfDay(now)
  // Visits that reached the site. One that our own browser failed checked nothing.
  const checks = sites.filter((s) => (s.check?.site?.at ?? 0) >= start).length
  const removed = requestsDone + listingsGone
  const sent = [o.letters.today && count(o.letters.today, 'letter'), forms && count(forms, 'web form')].filter((x): x is string => !!x)
  const work = [checks && `checked ${count(checks, 'site')}`, searches && `ran ${count(searches, 'search', 'searches')}`, sent.length && `sent ${listed(sent)}`].filter((x): x is string => !!x)
  const came = [signUps && `${count(signUps, 'person', 'people')} signed up`, audits && `${nf(audits)} started a free audit`].filter((x): x is string => !!x)
  return [work.length ? `Today Sepia ${listed(work)}.` : removed ? '' : 'Sepia has had nothing to do yet today.', removed ? `${count(removed, 'removal')} ${removed === 1 ? 'was' : 'were'} confirmed.` : '', came.length ? `${capital(listed(came))}.` : ''].filter(Boolean).join(' ')
}

/** Empty when a need says it already. */
export function lettersSaid(l: AdminOverview['letters'], now = Date.now()): string {
  if (l.state === 'held') return `No letter and no form has gone out${l.hold?.since ? ` ${span(l.hold.since, now)}` : ''}.${l.hold?.reason ? ` The reason: ${l.hold.reason.replace(/\.?$/, '.')}` : ''}${l.hold?.environment ? ' The hold was set on the server (OUTBOUND_PAUSED) and can only be ended there.' : ''}`
  if (l.state !== 'going') return ''
  return l.lastSentAt === null ? 'No letter has gone out yet.' : `The last letter went out ${ago(l.lastSentAt, now)}.`
}

// ───────────── sites ─────────────

/** `browserDown`: what is known is from before. */
export function sitesSaid(d: Pick<AdminSites, 'sites' | 'checksOn'>, now = Date.now(), browserDown = false): Said {
  const searched = people(d.sites).filter(isKnown)
  const removed = people(d.sites).filter((s) => isKnown(s.optOut))
  const off = !d.checksOn && 'The daily check is off, so we only know this from work for customers.'
  if (browserDown) return said('Our browser is down, so nothing can be searched now.', searched.length > 0 && 'This is how the sites were before that.')
  if (!searched.length) return said('No site has been tried yet.', off)
  const n = searched.length
  const bad = searched.filter(isBad).length
  const proven = searched.filter(isProven).length
  const fresh = people(d.sites).filter((s) => inTrouble(s) && brokeLately(s, now)).map((s) => s.name)
  const refused = removed.filter((s) => isBad(s.optOut)).length
  const lead = bad ? (n === 1 ? 'We cannot search the one site we have tried.' : `${nf(bad)} of ${nf(n)} sites cannot be searched.`) : proven === n ? (n === 1 ? 'We can search the one site we have tried.' : `We can search all ${nf(n)} sites we have tried.`) : n === 1 ? 'The one site we have checked opens for us.' : `All ${nf(n)} sites we have checked open for us.`
  const customers = bad || proven === n ? null : !proven ? 'No customer has been searched there yet.' : `${proven === 1 ? 'One has' : `${nf(proven)} have`} been searched for a customer, and it worked.`
  const removals = !removed.length ? 'No removal has been needed yet.' : refused ? `${nf(refused)} of ${nf(removed.length)} ${refused === 1 ? 'does' : 'do'} not accept our removal requests.` : removed.length === 1 ? 'The one we asked for a removal accepted it.' : `All ${nf(removed.length)} we asked for a removal accept our requests.`
  return said(lead, fresh.length > 0 && `${fresh.length > 3 ? nf(fresh.length) : listed(fresh)} stopped working since yesterday.`, customers, removals, off)
}

/** How the broker forms do, for the head of their part of the list. */
export function formsSaid(sites: readonly AdminSite[]): string {
  const known = sites.filter(isKnown)
  const ok = known.filter((s) => s.state === 'working').length
  const lead = 'Companies that take a request only through a form on their site.'
  return !known.length ? `${lead} None has been needed yet.` : `${lead} ${ok === known.length ? (ok === 1 ? 'The one we have used works.' : `All ${nf(ok)} we have used work.`) : `${nf(ok)} of the ${nf(known.length)} we have used ${ok === 1 ? 'works' : 'work'}.`}`
}

const DID = {
  search: ['We searched it once in the last 30 days and it', 'answered', 'searches'],
  removal: ['We asked it once for a removal in the last 30 days and it', 'accepted', 'removal requests'],
  form: ['We sent it once in the last 30 days and it', 'took', 'forms'],
} as const
/** "It answered 77 of 80 searches in the last 30 days." Never a percentage. */
function triesSaid(h: AdminPageHealth, what: keyof typeof DID): string {
  const { tries, worked } = h.days30
  const [once, did, many] = DID[what]
  if (!tries) return ''
  if (tries === 1) return `${once} ${!worked ? 'did not work' : what === 'search' ? 'answered' : 'worked'}.`
  return `It ${did} ${worked === tries ? `all ${nf(tries)}` : worked ? `${nf(worked)} of ${nf(tries)}` : `none of ${nf(tries)}`} ${many} in the last 30 days.`
}
const removals = (h: AdminPageHealth): string => (neverTried(h) ? 'No one has needed a removal there yet.' : h.state === 'working' ? 'It accepts removal requests too.' : h.state === 'not_checked' ? 'No one has needed a removal there lately.' : 'Removals do not work either.')

const WAITS = 'It waits until the site drops it.'
/** What is wrong and since when, as one sentence about `it`. */
function wrong(h: AdminPageHealth, it: string, now: number): string {
  if (h.since === null) return { human_check: `${it} asks for a human check on and off.`, turns_away: `${it} turns us away on and off.`, changed: `We can use ${it} only some of the time.` }[h.state as 'changed']
  const time = span(h.since, now)
  return { human_check: `${it} has asked for a human check ${time}.`, turns_away: `${it} has turned us away ${time}.`, changed: `We have not been able to use ${it} ${time}.` }[h.state as 'changed']
}
/** Many tries, and it fails now and then to this day. */
const shaky = (h: AdminPageHealth, now: number) => h.days30.tries >= 10 && h.days30.worked < h.days30.tries * 0.9 && !isLong(h.workingSince, now)

export function siteSaid(s: Pick<AdminSiteDetail, keyof AdminSite | 'checkPage'>, now = Date.now()): Said {
  const { name, optOut } = s
  if (s.kind === 'broker_form') {
    if (neverTried(s)) return said(`The form of ${name} has not been needed yet.`)
    if (s.state === 'not_checked') return said(`The form of ${name} was not needed lately.`, lastSaid(s, now))
    return said(s.state === 'working' ? `The form of ${name} works${shaky(s, now) ? ', but not every time' : ''}.` : capital(wrong(s, `the form of ${name}`, now)), s.state === 'human_check' && WAITS, triesSaid(s, 'form'))
  }
  if (s.note) return said(`We do not search ${name}.`, s.note, optOut && isKnown(optOut) && removals(optOut))
  if (s.state === 'not_checked') {
    const never = neverTried(s)
    return said(never ? `${name} has not been tried yet.` : `${name} was not tried lately.`, !never && lastSaid(s, now), s.checkPage ? 'The daily check will open it when its turn comes.' : 'The daily check is off, so we learn about it from the next search for a customer.')
  }
  const tried = triesSaid(s, 'search')
  if (s.state === 'working') {
    if (optOut && isBad(optOut)) return said(`${name} can be searched, but takes no removals.`, wrong(optOut, 'its opt-out page', now).replace(/^i/, 'I'), optOut.state === 'human_check' && WAITS, tried)
    return isProven(s) ? said(`${name} works${shaky(s, now) ? ', but not every time' : ''}.`, tried, optOut && removals(optOut)) : said(`${name} opens for us.`, s.days30.tries ? tried : 'No customer has been searched there lately.', optOut && removals(optOut))
  }
  const lead = wrong(s, name, now)
  const both = optOut?.state === s.state && lead === wrong(optOut, name, now)
  return said(both ? lead.replace(/\.$/, ', for searches and removals.') : lead, why(s), s.state === 'human_check' && WAITS, tried, optOut && !both && (optOut.state === 'working' ? 'It still accepts removal requests.' : removals(optOut)))
}
const lastSaid = (h: AdminPageHealth, now: number) => {
  const at = Math.max(h.lastSuccessAt ?? 0, h.lastFailureAt ?? 0)
  return `It last ${at === h.lastSuccessAt ? 'worked' : 'failed'} ${ago(at, now)}.`
}

/** How somebody is removed there. The address is linked beside it. */
export function removalSaid(s: Pick<AdminSiteDetail, 'kind' | 'optOutRoute' | 'optOut'>): string {
  const r = s.optOutRoute
  if (!r.url) return 'We do not know yet where to ask for a removal.'
  if (s.kind === 'broker_form') return 'Sepia fills in the company’s own form.'
  const asks = r.requires.length ? ` It also asks for ${listed(r.requires.map((x) => `the ${plain(x.replace(/([A-Z])/g, '_$1').toLowerCase())}`))}.` : ''
  const confirm = { email_link: ' and then opens the link the site sends by email', phone: '. The site then wants to confirm it by phone', none: '' }[r.confirmation ?? 'none']
  const how = s.optOut?.days30.tries ? ` ${triesSaid(s.optOut, 'removal')}` : ''
  return `Sepia fills in the site’s opt-out page${r.needsListingUrl ? ' with the link to the person’s listing' : ''}${confirm}.${r.needsAccount ? ' The site wants an account for that.' : ''}${asks}${how}`
}

// ───────────── customers ─────────────

export const progress = (c: Pick<AdminCustomer, 'counts'>) => ({ removed: c.counts.requestsDone + c.counts.listingsGone, all: c.counts.requests + c.counts.listings })
/** "12 of 40 removed", or "12 found" by an audit, which removes nothing. Empty before there is anything. */
export function progressSaid(c: Pick<AdminCustomer, 'counts' | 'plan'>): string {
  const { removed, all } = progress(c)
  return !all ? '' : c.plan === 'free' && !removed ? `${nf(all)} found` : `${nf(removed)} of ${nf(all)} removed`
}
export function planSaid(c: Pick<AdminCustomer, 'plan' | 'people' | 'payer'>): string {
  if (c.payer !== null) return `On customer ${c.payer}’s plan`
  return c.people > 1 ? `${PLAN[c.plan]}, ${nf(c.people)} people` : PLAN[c.plan]
}
/** A customer in a line, where there is no room or no need for columns. */
export function customerInShort(c: AdminCustomer): string {
  const m = c.money
  const money = !m ? '' : m.paysUsd === null ? `Pays a price we do not know, cost ${usd(m.costUsd)} so far.` : m.paysUsd === 0 ? `Pays nothing${m.costUsd ? `, cost ${usd(m.costUsd)}` : ''}.` : `Pays ${usd(m.paysUsd)} a year, cost ${usd(m.costUsd)} so far, ${m.leftUsd! < 0 ? `loses ${usd(-m.leftUsd!)}` : `leaves ${usd(m.leftUsd!)}`}.`
  return [`${planSaid(c)}.`, progressSaid(c) && `${progressSaid(c)}.`, money].filter(Boolean).join(' ')
}
/** What is wrong with a customer, in a few words. */
export const troubleSaid = (c: Pick<AdminCustomer, 'trouble' | 'counts'>): string[] =>
  c.trouble.map((t) => ({ stuck: `${count(c.counts.requestsStuck, 'request')} stuck`, gave_up: `${count(c.counts.listingsFailed, 'removal')} given up on`, ai_waits: 'reached the AI limit', loss: 'costs more than they pay' })[t])

export function customersSaid(d: AdminCustomers, filtered: string | null): Said {
  const { customers, paying, trouble } = d.all
  if (filtered) return said(d.total ? `${count(d.total, 'customer')} ${filtered}.` : `No customer ${filtered}.`)
  if (!customers) return said('No customers yet.')
  // The row right below says how they do.
  if (customers === 1) return said('One customer.')
  return said(`${count(customers, 'customer')}, ${paying === customers ? 'all paying' : paying ? `${nf(paying)} of them paying` : 'none paying yet'}.`, trouble ? `${nf(trouble)} ${trouble === 1 ? 'needs' : 'need'} a look.` : 'None needs a look.')
}

const STATE: Record<Exclude<AdminWorkState, 'working'>, string> = { setting_up: 'is still setting up', audit_only: 'has only the free audit', ai_waits: 'has reached the AI limit', paused: 'has paused their removals', stopped: 'told us to stop', leaving: 'is being deleted' }
/** What Sepia gave up on for them: "1 request and 2 removals". Empty: nothing. */
const gaveUp = (c: Pick<AdminCustomer, 'counts'>) => listed([c.counts.requestsStuck && count(c.counts.requestsStuck, 'request'), c.counts.listingsFailed && count(c.counts.listingsFailed, 'removal')].filter((x): x is string => !!x))

export function customerSaid(c: AdminCustomerDetail, now = Date.now()): Said {
  const who = `Customer ${c.number}`
  const had = progressSaid(c)
  const failed = gaveUp(c)
  const looked = c.kind === 'dependent' && 'Somebody else looks after them, so they have no sign-in.'
  const again = c.work === 'working' && c.progress.nextRunAt !== null && `Sepia works on this again ${next(c.progress.nextRunAt, now)}.`
  const state = c.work === 'working' ? '' : STATE[c.work]
  if (failed) return said(`${who} has ${failed} that Sepia could not finish.`, had && `${had}.`, state ? `This customer ${state}.` : again || '', looked)
  if (state) return said(`${who} ${state}.`, had ? `${had}.` : c.work === 'audit_only' && 'It has found nothing yet.', looked)
  const last = Math.max(0, ...c.done.map((d) => d.at))
  const idle = !had ? '' : !last ? 'Nothing has been done for them lately.' : now - last > 7 * 86_400_000 ? `Nothing has been done for them since ${date(last, now)}.` : 'Nothing is stuck.'
  return said(had ? `${who}: ${had}.` : `There is nothing to remove for customer ${c.number} yet.`, idle, again, looked)
}

/** Cards that wait for the customer, by the kind the code gives them. */
const CARD: Record<string, [string, string]> = {
  approve_first_letters: ['the first letters to approve', 'the first letters to approve'],
  unclear_reply: ['unclear reply', 'unclear replies'],
  form_blocked: ['form to fill in themselves', 'forms to fill in themselves'],
  complaint: ['complaint to file', 'complaints to file'],
  question: ['question', 'questions'],
  verify_email: ['address to confirm', 'addresses to confirm'],
  confirm_listing: ['listing to confirm', 'listings to confirm'],
  add_detail: ['detail to add', 'details to add'],
}
const cards = (t: { kind: string; n: number }) => (t.kind === 'approve_first_letters' ? 'the first letters to approve' : count(t.n, ...(CARD[t.kind] ?? ([plain(t.kind), plain(t.kind)] as [string, string]))))
const WITH_BROKER = ['sent', 'acknowledged', 'answered'] as const
const WITH_SITE = ['submitted', 'awaiting_email', 'opted_out'] as const
const STOPS = { month: 'they reached their limit for 30 days', year: 'they reached their limit for a year', household_month: 'their plan reached its limit for 30 days', household_year: 'their plan reached its limit for a year', global_day: 'today’s limit for everybody is reached' } as const

/** What waits, and for whom. Empty: nothing does. */
export function waitsFor(c: AdminCustomerDetail, now = Date.now()): { who: string; what: string; bad?: boolean }[] {
  const { requests, listings } = c.progress
  const sum = (o: Record<string, number>, keys: readonly string[]) => keys.reduce((n, k) => n + (o[k] ?? 0), 0)
  const oldest = Math.min(...c.openTasks.map((t) => t.oldestAt))
  const [brokers, sites, failed] = [sum(requests, WITH_BROKER), sum(listings, WITH_SITE), gaveUp(c)]
  return [
    ...(failed ? [{ who: 'You', what: `${capital(failed)} that Sepia gave up on. Find out why, then put the work back.`, bad: true }] : []),
    ...(c.limits.stop ? [{ who: 'The AI limit', what: `${capital(STOPS[c.limits.stop])}. Letters go on, the rest waits.`, bad: c.limits.stop !== 'global_day' }] : []),
    ...(c.openTasks.length ? [{ who: 'The customer', what: `${capital(listed(c.openTasks.map(cards)))}, asked ${ago(oldest, now)}.` }] : []),
    ...(brokers ? [{ who: 'Brokers', what: `${count(brokers, 'letter')}, no final answer yet.` }] : []),
    ...(sites ? [{ who: 'Sites', what: `${count(sites, 'removal')} asked for, not confirmed yet.` }] : []),
  ]
}

/** How to put back to work what Sepia gave up on: the operator's own commands (apps/api/src/removals-cli.ts, people-search-cli.ts). */
export function customerFix(c: AdminCustomerDetail): string {
  const cli = 'pnpm --filter @sepia/api'
  const seen = [...new Set(c.failures.flatMap((f) => (f.site ? [f.site.replace(/^(ps|broker):/, '')] : [])))]
  return [
    `Customer ${c.number} has ${gaveUp(c)} that Sepia could not finish.`,
    ...(c.counts.requestsStuck ? [`Stuck requests, with the reason: ${cli} removals stuck`, `After the cause is fixed: ${cli} removals retry <broker id>`] : []),
    ...(c.counts.listingsFailed ? [`Removals given up on, by site: ${cli} removals`, `After the cause is fixed: ${cli} people-search retry <site id>`] : []),
    ...(seen.length ? [`Ids of the brokers and sites that failed for this customer lately: ${seen.join(', ')}`] : []),
  ].join('\n')
}

/** Why somebody pays nothing. */
const FOR_FREE: Partial<Record<AdminCustomer['plan'], string>> = { code: ', on an access code', given: ', on a plan from us', test: ', on a test purchase', open: ', while it is open to all' }

/** One line that adds up. */
export function customerMoney(c: AdminCustomerDetail, now = Date.now()): string {
  const r = c.result
  // The sum looks back a year.
  const time = now - new Date(`${c.joined}-01T00:00:00Z`).getTime() > 365 * 86_400_000 ? 'in the last year' : 'so far'
  const ai = (n: number) => (n ? `AI work has cost ${usd(n)} ${time}` : 'No AI work has been needed yet')
  if (!r) return `${c.pays.yearUsd === null ? 'Pays a price we do not know.' : `${c.payer === null ? 'Another customer' : `Customer ${c.payer}`} pays for this one.`} ${ai(c.ai.days365Usd)}.`
  if (!r.incomeUsd) return `Pays nothing${FOR_FREE[c.plan] ?? ''}. ${ai(r.aiUsd)}.`
  const costs = r.saleCostsUsd ? `${r.aiUsd ? `${ai(r.aiUsd)} and` : 'So far'} the sale ${usd(r.saleCostsUsd)}` : ai(r.aiUsd)
  const left = `${r.leftUsd < 0 ? `loses ${usd(-r.leftUsd)}` : `leaves ${usd(r.leftUsd)}`}${r.saleCostsUsd === null ? ` before ${c.pays.store === 'web' ? 'card' : 'store'} fees` : ''}`
  const end = c.pays.endsAt ? ` The plan ${c.pays.renews ? 'renews' : 'ends'} on ${date(c.pays.endsAt, now)}.` : ''
  return `Pays ${usd(r.incomeUsd)} a year${c.pays.store ? ` through ${STORE[c.pays.store]}` : ''}. ${costs}, which ${left}.${end}`
}

/** How the agent that works on people-search sites gets on, in a few sentences. Only what is not nothing; `bad` is for the owner. */
export function agentSaid(a: AdminAgent, now = Date.now()): { text: string; bad?: true }[] {
  const { cases, running, stuck, steps, handedOver, unsettled } = a
  const refused = a.refused.reduce((n, r) => n + r.n, 0)
  const why = mostlyRefused(a.refused)
  const now_ = running ? `${count(running, 'case')} ${running === 1 ? 'is' : 'are'} running now` : 'No case is running now'
  return [
    { text: `${now_}${cases ? `, and ${nf(cases)} ${cases === 1 ? 'was' : 'were'} worked on in the last ${a.days} days` : ''}.` },
    ...(stuck ? [{ text: `${count(stuck, 'case')} ${stuck === 1 ? 'is' : 'are'} stuck.`, bad: true as const }] : []),
    ...(handedOver.n ? [{ text: `${count(handedOver.n, 'step')} ${handedOver.n === 1 ? 'waits for a customer' : 'wait for customers'}, because the site lets only their own browser in.${handedOver.oldestAt === null ? '' : ` The ${handedOver.n === 1 ? 'card is' : 'oldest is'} from ${ago(handedOver.oldestAt, now).replace(/^on /, '')}.`}` }] : []),
    ...(unsettled ? [{ text: `${count(unsettled, 'removal request')} may have gone out without a sign that ${unsettled === 1 ? 'it' : 'they'} arrived. Sepia looks at the listing before it sends another.` }] : []),
    ...(refused ? [{ text: `Our rules refused ${count(refused, 'step')} the agent asked for${why ? `, mostly because ${why}` : ''}. ${nf(steps)} went ahead.` }] : []),
  ]
}

// ───────────── money ─────────────

/** "A case costs about $0.60 of AI work." Empty: it worked on nobody. */
export const caseCostSaid = (m: Pick<AdminMoney, 'cases'>): string => (!m.cases ? '' : `AI work for people-search sites cost ${usd(m.cases.usd / m.cases.n)} ${m.cases.n === 1 ? 'for the one case of the last 30 days' : `a case in the last 30 days, over ${nf(m.cases.n)} cases`}.`)

/** What a month's sum leaves out because nobody has set it: in words, and the settings for whoever sets them. */
export function missingCosts(m: AdminMoney): { what: string[]; copy: string } | null {
  const { fixedMonthUsd, perSaleUsd, perSalePercent } = m.costs
  const fees = [...(perSaleUsd === null ? ['ADMIN_COST_PER_SALE_USD= (dollars, the fixed fee on each sale)'] : []), ...(perSalePercent === null ? ['ADMIN_COST_PER_SALE_PERCENT= (the percentage on each sale)'] : [])]
  if (fixedMonthUsd !== null && !fees.length) return null
  return {
    what: [...(fees.length ? [fees.length === 2 ? 'store and card fees' : 'part of the store and card fees'] : []), ...(fixedMonthUsd === null ? ['the cost of running the service'] : [])],
    copy: ['Set these in the API’s .env on the server, then restart the API:', ...(fixedMonthUsd === null ? ['ADMIN_COST_FIXED_MONTH_USD= (dollars, what the service costs a month)'] : []), ...fees].join('\n'),
  }
}

/** Whole dollars, where the sum below says it to the cent. */
const round = (n: number) => usd(n < 10 ? n : Math.round(n))

export function moneySaid(m: AdminMoney): Said {
  const { incomeUsd, leftUsd, aiUsd, fixedUsd } = m.result
  const n = m.paying.customers
  const missing = missingCosts(m)
  const unknown = m.paying.priceUnknown ? `${count(m.paying.priceUnknown, 'customer')} ${m.paying.priceUnknown === 1 ? 'pays' : 'pay'} a price we do not know, which is not counted.` : null
  if (!n) return said('Nobody pays yet.', aiUsd ? `AI work cost ${usd(aiUsd)} in the last 30 days.` : 'No AI work was needed in the last 30 days.', !!fixedUsd && `Running the service costs ${usd(fixedUsd)} a month.`)
  const before = missing ? `, before ${listed(missing.what)}` : ''
  const lead = leftUsd < 0 ? `We lose about ${round(-leftUsd)} a month${before}.` : leftUsd === 0 ? `What comes in goes out again${before}.` : `About ${round(leftUsd)} a month is left${before}.`
  return said(lead, `${count(n, 'customer')} ${n === 1 ? 'pays' : 'pay'}, about ${round(incomeUsd)} a month in all.`, unknown)
}

/** The sum of a month. The lines before the last add up to it. */
export function monthSum(m: AdminMoney): { what: string; usd: number }[] {
  const r = m.result
  const out = [...(r.saleCostsUsd === null ? [] : [{ what: 'Store and card fees', usd: -r.saleCostsUsd }]), ...(r.fixedUsd === null ? [] : [{ what: 'Running the service', usd: -r.fixedUsd }]), { what: 'AI work', usd: -r.aiUsd }]
  return [{ what: 'Customers pay', usd: r.incomeUsd }, ...out, { what: 'Left', usd: r.leftUsd }]
}

/** Who pays, a line for each size of plan. */
export function payersSaid(m: AdminMoney): string[] {
  const sizes = [...new Set(m.paying.byPlan.map((p) => p.people))].sort((a, b) => a - b)
  return sizes.map((people) => {
    const rows = m.paying.byPlan.filter((p) => p.people === people).sort((a, b) => b.customers - a.customers)
    const n = rows.reduce((t, p) => t + p.customers, 0)
    const stores = rows.length === 1 ? ` through ${STORE[rows[0]!.store]}` : `: ${listed(rows.map((p) => `${nf(p.customers)} through ${STORE[p.store]}`))}`
    return `${count(n, 'customer')} ${n === 1 ? 'pays' : 'pay'} for ${count(people, 'person', 'people')}, ${usd(rows.reduce((t, p) => t + p.yearUsd, 0))} a year${stores}.`
  })
}
/** Who does not, by why. `who` leads to them. */
export function freeSaid(m: AdminMoney): { plan: keyof typeof FREE; who: string; how: string }[] {
  const n = { ...m.unpaid, free: m.free }
  return (Object.keys(FREE) as (keyof typeof FREE)[]).flatMap((plan) => (n[plan] ? [{ plan, who: count(n[plan], 'customer'), how: FREE[plan][n[plan] === 1 ? 0 : 1] }] : []))
}
const FREE = {
  code: ['uses an access code.', 'use an access code.'],
  given: ['has a plan we gave them.', 'have a plan we gave them.'],
  test: ['made a test purchase.', 'made a test purchase.'],
  covered: ['is on somebody else’s plan.', 'are on somebody else’s plan.'],
  open: ['has everything free while it is open to all.', 'have everything free while it is open to all.'],
  free: ['has only the free audit.', 'have only the free audit.'],
} as const
