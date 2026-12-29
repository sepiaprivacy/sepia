// The lead: one model that works a person's case. It plans the searches of a round, best first and with a reason for each group;
// code keeps the plan and works through it. When there is something to decide it is woken, reads where the case stands, hands out
// a few small jobs, each with its reason, and changes the plan. It chooses what to try, writes the web queries, follows what was
// found, doubts a weak result, asks the person when only they can say, and stops when nothing is worth trying.
//
// What it cannot do is held elsewhere and by code. It sees ids and gaps, never a name, an age, a place or page text. A job
// it asks for is checked (`LeadDesk.act`): consent, allowed sites, limits, money and repeats. It does not say who a listing
// is, and cannot call anything found, absent or gone.

import type { WebQuery } from '@sepia/core'
import { WEB_QUERY_LIMITS, WEB_SPELLINGS, WEB_WORDS } from '@sepia/core'
import { z } from 'zod/v4'
import type { AgentHarness, HarnessStop, HarnessTool } from './harness.ts'
import { LEAD_PLAYBOOK, leadPlaybookTools, type LeadPlaybook } from './playbook.ts'

// ───────────── what it sees ─────────────

/** The case as the lead sees it: short ids and fixed words. Nothing in it is personal. */
export interface CaseView {
  /** How many people share the legal name, as far as known. */
  name: 'common' | 'uncommon' | 'unknown'
  facts: { id: string; kind: string; role: string | null; standing: string; seenOn: string[]; /** What cannot be done with it, such as a spelling. */ note?: string }[]
  /** `full`: it had as many searches as one round makes there. `other_round`: this round does not ask it. */
  sites: { id: string; state: 'ready' | 'busy' | 'searched' | 'full' | 'closed' | 'not_searchable' | 'other_round'; /** Of a closed one: what it did, in fixed words. */ shut?: string; takes: 'name' | 'name_and_city'; answers: 'often' | 'sometimes' | 'rarely' | 'unknown'; searches: string[]; /** One search is all it gets in a round. */ once?: boolean; /** The person has, or had, a ready search for it. */ handed?: boolean; /** How an earlier round ended there. */ before?: string }[]
  listings: { id: string; siteId: string; state: string; agrees: string[]; conflicts: string[]; missing: string[]; seen: 'on_the_site' | 'own_page_read' | 'search_engine_only' | 'given_by_the_person'; /** Its own page cannot be opened. */ shut?: boolean; opened: number; removal: string | null }[]
  /** What code would do next, best first. */
  open: { id: string; kind: string; reason: string; siteId: string; nameId: string | null; cityId: string | null; listingId: string | null }[]
  running: string[]
  /** What is still to come of its plan. Absent where nothing can be planned. */
  plan?: { nameId: string; cityId: string | null; sites: string[] }[]
  /** The newest results, newest first. A site that has nobody is said under its site only. `fresh`: since the lead was last asked. */
  recent: { what: string; result: string; why: string | null; fresh?: boolean }[]
  web: { state: 'on' | 'off' | 'declined' | 'between_rounds'; left: number; /** Days since an earlier round asked an engine. */ before?: number; engines: { name: string; state: 'ready' | 'pausing' | 'resting' }[] }
  left: { jobs: number; questions: number; /** Jobs that may start now. */ places?: number }
  /** Whether anything may be done in the person's name now, or why not. */
  removal: string
}

/** Steps toward getting one listing taken down. Each needs the person's yes to that listing. */
export const REMOVAL_STEPS = ['opt_out', 'confirm_link', 'recheck', 'send_letter', 'hand_over_removal', 'hand_over_look'] as const
export type RemovalStep = (typeof REMOVAL_STEPS)[number]

export type LeadAction =
  | { do: 'search_site'; site: string; name: string; city: string | null; why: string }
  | { do: 'plan'; steps: { sites: string[]; name: string; city: string | null; why: string }[]; instead: boolean; why: string }
  | { do: 'web_search'; query: WebQuery; why: string }
  | { do: 'open_listing' | 'challenge' | 'ask_person'; listing: string; why: string }
  | { do: RemovalStep; listing: string; why: string }
  | { do: 'hand_over_search'; site: string; why: string }
  | { do: 'wait'; direction: string; days: number; why: string }
  | { do: 'drop'; direction: string; why: string }
  | { do: 'finish'; why: string }

export interface LeadDesk {
  view(): Promise<CaseView>
  /**
   * Checks the action and, when it is allowed, hands it out. `said` tells the lead what happened or which rule it met. `rest`: nothing
   * was handed out and there is nothing to do before the running jobs end. `noted`: nothing had to be done for it. `planned`: searches
   * went into the plan, `started` of them at once.
   */
  act(action: LeadAction): Promise<{ ok: boolean; said: string; then?: 'rest' | 'noted' | 'planned'; started?: number }>
  /** It keeps a plan of searches: one that has no place now is planned, not refused. */
  plans?: boolean
  /** What all agents know about the sites. Absent with PLAYBOOK=off. */
  playbook?: LeadPlaybook
}

export interface LeadRun {
  sent: number
  dropped: number
  /** Calls that met a rule. */
  refused: number
  /** Code agreed that there is nothing more to find. */
  finished: boolean
  stop: HarnessStop | 'refusals' | 'full'
  error?: string
  costUsd: number
}

/** Jobs one waking may hand out. */
export const LEAD_JOBS = 6
/**
 * Answers with a refusal in them after which it is sent back to sleep: it is not getting anywhere. All calls of one answer were
 * written before the first was refused, so together they are one mistake.
 */
export const LEAD_REFUSALS = 3
/** Calls one waking may make in all. A model may ask for every site of the catalog in one answer. */
const LEAD_CALLS = 150
/** Searches one plan may name, and groups it may have. */
const PLAN = { groups: 12, sites: 80 } as const

/** Only where there is a plan to keep: not between rounds, when nothing is searched, and not on paper. */
const PLANNING = `Planning:
- Searches are planned, not handed out one by one. plan takes all that are worth making, as groups in the order they should run: the same name and city on many sites, with one reason that is true for each of them. Code starts them in that order, each as soon as there is a place, and does not ask you again for sites that simply answered. A site that gets one search a round is asked for the legal name where the person lives now, so do not plan another there.
- The case says how many places are free now. Only jobs other than searches need one of them.
- When something was found, change the plan: new groups go ahead of what is still planned, and "instead" throws the rest away. What is under "Your plan" is on its way: do not name it again unless it should come sooner.

`

const system = (plans: boolean) => `You lead a case for a privacy service. One person has asked us to find every people-search site that lists them, to get those listings taken down, and to make sure that they stay down. A missed listing leaves their home address online. A stranger's listing taken for theirs is worse.

You are woken when there is something to decide. Read the case, hand out the jobs worth doing now, all in one answer, and stop. You are woken again when something was found, when sites shut us out, or when little is left to do. If nothing needs you now, just stop: code does what is planned on its day.

You see ids and gaps, not values: F1 is a fact (a name, a city, a relative), L1 a listing, D1 something code would do next. Code fills in the values, checks every job and judges every listing. You cannot declare that a listing is or is not the person.

${plans ? PLANNING : ''}Finding:
- One job per site at a time. Start with the legal name where the person lives now, on the sites that answer often, then on those that answer sometimes. Then change one thing: another name, an earlier city. A site line says what the site takes and what it answered. Do not ask the same again.
- Before the person is asked about a listing, its own page is read (open_listing). It often shows a city or a name nobody gave us.
- Follow such a fact (standing "proven", or "lead" when only one listing shows it) to the other sites. This is how the listings are found that a plain search misses.
- Doubt a weak result: when a listing fits on little, or two disagree, use challenge to have its page read afresh by somebody who does not know your opinion.
- A closed site stays closed for the round, and the case says why: it asked for a human check, it refused, or it wants something first (an agreement, an email address, a card, an account) or sends the search on. Nobody gets past a check here, and nobody accepts, gives or signs up for anything in the person's name. Call it what it is in a reason: a site that wants an email address did not turn us away.
- Go around a closed site with a web search for its pages. One query names up to six sites, so let closed ones collect and ask for them together, not one by one as each closes. If that shows nothing, let the person look (hand_over_search) where the site asked for a check or refused. Where it wants something first, nobody is asked to give it.
- "Theirs" is only what the person said. "Asked, no answer yet" is not a yes, however well a listing fits.

Web search asks a search engine from our own browser. You compose the query from fact ids: name (always the person); all: facts that must be there; any: facts of which one must be there; sites: only these; not_sites: not these; words.
- Engines are other hosts than the sites, so web searches run beside the site searches from the start: nothing waits for them. The order that works: the name, the city and the age on the open web; then closed sites, six in a query, fastpeoplesearch and whitepages before the others; then earlier cities, one at a time.
- It is for what a site search cannot reach: sites closed to us, and sites we do not know. An engine that is pausing is asked again by itself a little later. The number left is a limit, not a target. One or two good queries are often all there is to ask.
- A common name needs a city, the age or a relative beside it. A rare name goes alone first, over the open web.
- A new query needs something new in it: another fact, another name, other sites. The same words in another order bring the same pages, and when a query brought nothing, the same query with a fact more brings nothing too.
- What an engine shows is a lead and proves nothing by itself.

Removal, once the person said that a listing is theirs:
- opt_out sends the site's form. confirm_link opens the link the site mailed: without it most sites do nothing. Code opens it by itself as soon as it is there.
- Then sites need days. Each listing says when its next look is planned. Code makes it on that day, so there is nothing to do or to wait for until then. recheck looks earlier, a day after the last step at the soonest.
- A form that went out is not sent again, by us or by the person, unless a look showed that the listing is still up. That a site does not let us look proves nothing either way. When all planned looks are over and none could read the page, hand_over_look asks the person to look with their own browser.
- When a form fails, think about why. It did not load: it is tried again on a later day (wait puts such a step off). The site refuses us or asks for a human check: go another way. send_letter writes to the company, where it has an address and no letter yet. hand_over_removal gives the person a card with the page and what to type. It costs them time, so it is for a form that never got through.
- A listing that comes back is removed again. The same owner may run another site.

finish says that nothing is left to try in this round. Use it when no job runs and nothing open is worth it. drop is for one line that is not worth it.

Every job needs why: one plain sentence, 25 words at most, for the person, who reads it in their app. Say what was seen that led to this step, not what the step is and not what an id stands for. Code writes the ids out: F1 becomes "your name", a city "Reno, NV", a relative their name, a birth year "your age", L1 "the Spokeo listing". So put the id where the words would stand, with no kind before it, and call the person "the person".
Good: "This site was not asked yet."
Good: "L1 shows F6 as an earlier home, and this site was not asked about F6 yet."
Good: "Nobody turned up in F2, and old addresses stay listed for years."
Bad: "The legal name F1 and current city F2 have not been searched on this site."
State only what the case shows. If code refuses something, read why and do something else.`

// ───────────── the case as text ─────────────

const list = (xs: readonly string[]) => xs.join(', ') || 'none'
const SITE_STATES: Record<Exclude<CaseView['sites'][number]['state'], 'other_round'>, string> = {
  ready: 'ready', busy: 'busy', searched: 'searched', full: 'searched, no more searches there this round', closed: 'closed', not_searchable: 'cannot be searched with these details',
}

export function renderCase(v: CaseView): string {
  const facts = v.facts.map((f) => `${f.id} ${f.kind}${f.role ? ` (${f.role})` : ''}, ${f.standing}${f.seenOn.length ? `, seen on ${list(f.seenOn)}` : ''}${f.note ? `, ${f.note}` : ''}`)
  // Once it is theirs, what fits and what is missing decides nothing any more.
  const listings = v.listings.map((l) => (l.removal ? `${l.id} on ${l.siteId}: ${l.state}. Removal: ${l.removal}` : `${l.id} on ${l.siteId}: ${l.state}. Agrees: ${list(l.agrees)}. Conflicts: ${list(l.conflicts)}. Missing: ${list(l.missing)}. Seen: ${l.seen.replace(/_/g, ' ')}${l.shut ? ', its own page is closed to us' : ''}${l.opened ? `, opened ${l.opened}x` : ''}`))
  // Sites of which the same is to be said stand on one line, and those this round does not ask are only counted: a catalog is long.
  const lines = new Map<string, string[]>()
  for (const s of v.sites) {
    if (s.state === 'other_round') continue
    const text = `${SITE_STATES[s.state]}${s.shut ? ` (${s.shut})` : ''}, takes a ${s.takes.replace(/_/g, ' ')}, answers ${s.answers}${s.once ? ', one search a round' : ''}${s.handed ? ', the person had a ready search for it' : ''}${s.before ? `. Earlier round: ${s.before}` : ''}${s.searches.length ? `. Searched: ${s.searches.join('; ')}` : ''}`
    lines.set(text, [...(lines.get(text) ?? []), s.id])
  }
  const others = v.sites.filter((s) => s.state === 'other_round').length
  const sites = [...[...lines].map(([text, ids]) => `${ids.join(', ')}: ${text}`), ...(others ? [`${others} ${lines.size ? 'more ' : ''}not in this round: each is asked again when its turn comes`] : [])]
  const open = v.open.map((d) => `${d.id} ${d.kind} ${d.siteId}${d.nameId ? ` name ${d.nameId}` : ''}${d.cityId ? ` city ${d.cityId}` : ''}${d.listingId ? ` listing ${d.listingId}` : ''} (${d.reason})`)
  const recent = v.recent.map((r) => `${r.fresh ? 'NEW ' : ''}${r.what} -> ${r.result}${r.why ? ` | you said: ${r.why}` : ''}`)
  const web = v.web.state === 'on' ? `on, ${v.web.left} searches left. ${v.web.engines.map((e) => `${e.name}: ${e.state}`).join(', ')}${v.web.before === undefined ? '' : `. An earlier round asked the web ${v.web.before} days ago`}` : v.web.state === 'between_rounds' ? 'not now, no search is under way' : v.web.state === 'declined' ? 'no, the person turned it off' : 'off'
  const part = (title: string, rows: readonly string[]) => `${title}\n${rows.length ? rows.map((r) => `- ${r}`).join('\n') : '- none'}`
  return [
    `The legal name is ${v.name === 'unknown' ? 'of unknown frequency (treat it as common)' : v.name}.`,
    part('Facts', facts),
    part('Listings', listings),
    part('Sites', sites),
    part('Newest results', recent),
    part('Running or waiting', v.running),
    ...(v.plan ? [part('Your plan, still to come', v.plan.map((g) => `${g.nameId}${g.cityId ? `+${g.cityId}` : ''}: ${g.sites.join(', ')}`))] : []),
    part('What code would do next, best first (you may do something else)', open),
    `Removal in the person's name: ${v.removal}.`,
    `Web search: ${web}.`,
    `Left this round: ${v.left.jobs} jobs, ${v.left.questions} questions to the person.${v.left.places === undefined ? '' : ` Places free now: ${v.left.places}.`}`,
  ].join('\n\n')
}

// ───────────── its tools ─────────────

const Why = z.string().min(8).max(4000).describe('One plain sentence, 25 words at most: what was seen that led to this')
/** Longer ones are cut, not refused: the step may be right. */
const WHY_LENGTH = 240
/** As many whole sentences as fit, else as many whole words. */
export function shortWhy(why: string): string {
  const text = why.replace(/\s+/g, ' ').trim()
  if (text.length <= WHY_LENGTH) return text
  const head = text.slice(0, WHY_LENGTH)
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('; '))
  return end > 40 ? head.slice(0, end) : head.slice(0, head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : WHY_LENGTH).replace(/[,;:]$/, '')
}
const Id = z.string().min(1).max(60)
const Ids = (max: number) => z.array(Id).max(max).optional()

const Site = z.object({ site: Id, name: Id.describe('A name fact, like F1'), city: Id.nullable().optional().describe('A city fact, or null for no city'), why: Why })
const Plan = z.object({
  groups: z.array(z.object({ sites: z.array(Id).min(1).max(PLAN.sites), name: Id.describe('A name fact, like F1'), city: Id.nullable().optional().describe('A city fact. Sites that take none are asked without it'), why: Why.describe('One plain sentence, 25 words at most, true for each site of the group: what was seen that led to this') })).min(1).max(PLAN.groups).describe('Best first'),
  instead: z.boolean().optional().describe('Throw away what is still planned. Without it these go ahead of the rest'),
})
const Web = z.object({
  name: Id.describe('A name fact of the person'),
  spelling: z.enum(WEB_SPELLINGS).optional(),
  all: Ids(WEB_QUERY_LIMITS.all).describe('Facts that must be there: cities, relatives, birth year (searched as an age)'),
  any: Ids(WEB_QUERY_LIMITS.any).describe('Facts of which one must be there'),
  sites: Ids(WEB_QUERY_LIMITS.sites).describe('Only these sites. Leave out for the open web'),
  not_sites: Ids(WEB_QUERY_LIMITS.notSites),
  words: z.array(z.enum(WEB_WORDS)).max(WEB_QUERY_LIMITS.words).optional(),
  why: Why,
})
const Listing = z.object({ listing: Id, why: Why })
/** An id, also when words stand around it. */
const Line = z.string().min(1).max(400)
const lineId = (s: string) => /\b[DL]\d{1,3}\b/i.exec(s)?.[0].toUpperCase() ?? s.slice(0, 60)
const WAIT_DAYS = 14
const Wait = z.object({ direction: Line.describe('The step, like D3, or its listing, like L1'), days: z.number().min(1).max(365).describe(`${WAIT_DAYS} at most`), why: Why })
const Closed = z.object({ site: Id, why: Why })
const Drop = z.object({ direction: Line.describe('Like D3'), why: Why })
const Finish = z.object({ why: Why })

/** One waking of the lead. */
export async function runLead(o: { harness: AgentHarness; model: string; desk: LeadDesk; maxCostUsd: number; maxJobs?: number; halt?: () => Promise<boolean> }): Promise<LeadRun> {
  const maxJobs = Math.min(o.maxJobs ?? LEAD_JOBS, LEAD_JOBS)
  const out = { sent: 0, dropped: 0, refused: 0, finished: false }
  let over: 'refusals' | 'full' | null = null
  let rest = false
  // Of the answer that is being worked on: did it meet a rule, and did it plan?
  let struck = false
  let planned = false
  let strikes = 0
  const refused = () => {
    out.refused++
    if (!struck && ++strikes >= LEAD_REFUSALS) over = 'refusals'
    struck = true
  }
  const plans = !!o.desk.plans

  const act = async (action: LeadAction): Promise<{ ok: boolean; result: string }> => {
    // Past the last place a search can still be planned, and a step put off or dropped. No other can, and that is no mistake of the lead's.
    const full = over === 'full'
    const needsNone = action.do === 'drop' || action.do === 'wait' || (plans && (action.do === 'plan' || action.do === 'search_site'))
    if (out.finished || rest || (over && !full) || (full && !needsNone)) return { ok: false, result: full ? 'No place is free now. Stop; you will be woken with the results.' : 'This waking is over. Stop now.' }
    const r = await o.desk.act(action)
    if (!r.ok) {
      refused()
      return { ok: false, result: strikes >= LEAD_REFUSALS ? `${r.said} Too many answers were refused. Stop now; you will be woken again.` : r.said }
    }
    if (r.then === 'planned') {
      planned = true
      out.sent += r.started ?? 0
      if (out.sent >= maxJobs) over = 'full'
      return { ok: true, result: r.said }
    }
    if (r.then === 'rest') rest = true
    else if (r.then === 'noted') return { ok: true, result: r.said }
    else if (action.do === 'finish') out.finished = true
    else if (action.do === 'drop' || action.do === 'wait') out.dropped++
    else if (++out.sent >= maxJobs) over = 'full'
    return { ok: true, result: over === 'full' ? `${r.said} That was the last place for now. Stop; you will be woken with the results.` : r.said }
  }
  const misread = (error: z.ZodError) => {
    refused()
    return { ok: false, result: `Not understood: ${error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ').slice(0, 300)}` }
  }
  const tool = <T extends { why: string }>(name: string, description: string, schema: z.ZodType<T>, to: (args: T) => LeadAction): HarnessTool => ({
    name,
    description,
    schema,
    async execute(raw) {
      const args = schema.safeParse(raw)
      if (args.success) return act(to({ ...args.data, why: shortWhy(args.data.why) }))
      return misread(args.error)
    },
  })
  /** What a new look could tell it: results and facts. Its own jobs, now waiting, are no news. */
  const newsIn = (v: CaseView) => JSON.stringify([v.facts, v.recent, v.listings.map((l) => [l.id, l.state])])
  const first = await o.desk.view()
  let shown = newsIn(first)
  const tools: HarnessTool[] = [
    { name: 'look', description: 'Read the case again. Only of use when a job has ended since you were woken; what you hand out now ends later.', schema: z.object({}), execute: async () => {
      const v = await o.desk.view()
      if (newsIn(v) === shown) return { ok: true, result: 'Nothing new since you last read it. Your jobs wait or run. Stop here: you are woken with their results.' }
      shown = newsIn(v)
      return { ok: true, result: renderCase(v) }
    } },
    ...(plans ? [{ name: 'plan', description: 'Plan the searches of this round, best first: groups of sites that are asked the same. Code works through it and wakes you when there is something to decide.', schema: Plan, execute: async (raw: unknown) => {
      const args = Plan.safeParse(raw)
      if (!args.success) return misread(args.error)
      const steps = args.data.groups.map((g) => ({ sites: g.sites, name: g.name, city: g.city ?? null, why: shortWhy(g.why) }))
      return act({ do: 'plan', steps, instead: args.data.instead ?? false, why: steps[0]!.why })
    } }] : []),
    tool('search_site', "Search one people-search site with a name and, where it takes one, a city. One job per site at a time.", Site, (a) => ({ do: 'search_site', site: a.site, name: a.name, city: a.city ?? null, why: a.why })),
    tool('web_search', 'Ask a search engine. You compose the query from fact ids; code writes it out. Two at most may wait at once.', Web, (a) => ({
      do: 'web_search',
      query: { name: a.name, spelling: a.spelling ?? 'first_last', all: a.all ?? [], any: a.any ?? [], sites: a.sites ?? [], notSites: a.not_sites ?? [], words: a.words ?? [] },
      why: a.why,
    })),
    tool('open_listing', "Open a listing's own page. A separate checker reads it, and code judges the listing again.", Listing, (a) => ({ do: 'open_listing', ...a })),
    tool('challenge', 'Have a listing you doubt checked afresh: its page is opened again and read by a checker who does not know your opinion. Once per listing.', Listing, (a) => ({ do: 'challenge', ...a })),
    tool('ask_person', 'Ask the person "Is this you?" about a listing whose own page was read or cannot be read. Code writes the question.', Listing, (a) => ({ do: 'ask_person', ...a })),
    tool('opt_out', "Send a site's own opt-out form for a listing the person said is theirs.", Listing, (a) => ({ do: 'opt_out', ...a })),
    tool('confirm_link', 'Open the confirmation link the site mailed for a listing.', Listing, (a) => ({ do: 'confirm_link', ...a })),
    tool('recheck', "Look at a listing's page again after an opt-out: gone, still there, or not to be seen.", Listing, (a) => ({ do: 'recheck', ...a })),
    tool('send_letter', 'Write to the company behind a listing. Code writes the letter.', Listing, (a) => ({ do: 'send_letter', ...a })),
    tool('hand_over_removal', "Give the person the last step of a removal that our browser cannot take: the site's page, what to type, and a button.", Listing, (a) => ({ do: 'hand_over_removal', ...a })),
    tool('hand_over_look', "Ask the person to look at a listing's page with their own browser, when the form went out and none of our looks could read the page.", Listing, (a) => ({ do: 'hand_over_look', ...a })),
    tool('hand_over_search', 'Give the person a ready search on a site that turns our browser away. They hand in the address of the listing they find.', Closed, (a) => ({ do: 'hand_over_search', ...a })),
    tool('wait', 'Put off a step of a removal that is open now, after a form that failed, and say why. It is done then. Not for running jobs or answers: just stop, and you are woken.', Wait, (a) => ({ do: 'wait', direction: lineId(a.direction), days: Math.min(WAIT_DAYS, Math.round(a.days)), why: a.why })),
    tool('drop', 'Say that something code would do next is not worth it. It is not offered again.', Drop, (a) => ({ do: 'drop', direction: lineId(a.direction), why: a.why })),
    tool('finish', 'Say that nothing more is worth trying in this round. Not while jobs run. Code checks whether that is so.', Finish, (a) => ({ do: 'finish', ...a })),
    ...(o.desk.playbook ? leadPlaybookTools(o.desk.playbook) : []),
  ]
  const known = await o.desk.playbook?.known()
  const run = await o.harness.run({
    model: o.model,
    system: system(plans) + (o.desk.playbook ? LEAD_PLAYBOOK : ''),
    prompt: `Something changed in the case. This is where it stands.\n\n${renderCase(first)}${known ? `\n\nWhat all agents know about the sites with a listing of theirs\n\n${known}` : ''}`,
    tools,
    maxSteps: maxJobs + (o.desk.playbook ? 9 : 6),
    maxToolCalls: LEAD_CALLS,
    maxCostUsd: o.maxCostUsd,
    halt: o.halt ?? (async () => false),
    // Asked after each answer. One that planned and met no rule has said what it wanted: it is not asked whether there is more.
    finished: () => {
      const end = out.finished || rest || over !== null || (planned && !struck)
      struck = planned = false
      return end
    },
    onRejected: async () => refused(),
  })
  return { ...out, stop: over ?? run.stop, ...(run.error ? { error: run.error } : {}), costUsd: run.costUsd }
}
