// The lead: one model that works a person's case step by step. Each time something changed it is woken, reads where the
// case stands, and hands out a few small jobs, each with its reason. It chooses what to try, writes the web queries,
// follows what was found, doubts a weak result, asks the person when only they can say, and stops when nothing is worth
// trying.
//
// What it cannot do is held elsewhere and by code. It sees ids and gaps, never a name, an age, a place or page text. A job
// it asks for is checked (`LeadDesk.act`): consent, allowed sites, limits, money and repeats. It does not say who a listing
// is, and cannot call anything found, absent or gone.

import type { WebQuery } from '@sepia/core'
import { WEB_QUERY_LIMITS, WEB_SPELLINGS, WEB_WORDS } from '@sepia/core'
import { z } from 'zod/v4'
import type { AgentHarness, HarnessStop, HarnessTool } from './harness.ts'

// ───────────── what it sees ─────────────

/** The case as the lead sees it: short ids and fixed words. Nothing in it is personal. */
export interface CaseView {
  /** How many people share the legal name, as far as known. */
  name: 'common' | 'uncommon' | 'unknown'
  facts: { id: string; kind: string; role: string | null; standing: string; seenOn: string[] }[]
  sites: { id: string; state: 'ready' | 'busy' | 'searched' | 'turned_away' | 'not_searchable'; answers: 'often' | 'sometimes' | 'rarely' | 'unknown'; searches: string[] }[]
  listings: { id: string; siteId: string; state: string; agrees: string[]; conflicts: string[]; missing: string[]; seen: 'on_the_site' | 'own_page_read' | 'search_engine_only' | 'given_by_the_person'; opened: number; removal: string | null }[]
  /** What code would do next, best first. */
  open: { id: string; kind: string; reason: string; siteId: string; nameId: string | null; cityId: string | null; listingId: string | null }[]
  running: string[]
  /** The newest results, newest first. */
  recent: { what: string; result: string; why: string | null }[]
  web: { state: 'on' | 'off' | 'waiting_for_the_person' | 'declined' | 'between_rounds'; left: number; engines: { name: string; state: 'ready' | 'resting' }[] }
  left: { jobs: number; questions: number }
  /** Whether anything may be done in the person's name now, or why not. */
  removal: string
}

/** Steps toward getting one listing taken down. Each needs the person's yes to that listing. */
export const REMOVAL_STEPS = ['opt_out', 'confirm_link', 'recheck', 'send_letter', 'hand_over_removal'] as const
export type RemovalStep = (typeof REMOVAL_STEPS)[number]

export type LeadAction =
  | { do: 'search_site'; site: string; name: string; city: string | null; why: string }
  | { do: 'web_search'; query: WebQuery; why: string }
  | { do: 'open_listing' | 'challenge' | 'ask_person'; listing: string; why: string }
  | { do: RemovalStep; listing: string; why: string }
  | { do: 'hand_over_search'; site: string; why: string }
  | { do: 'wait'; direction: string; days: number; why: string }
  | { do: 'drop'; direction: string; why: string }
  | { do: 'finish'; why: string }

export interface LeadDesk {
  view(): Promise<CaseView>
  /** Checks the action and, when it is allowed, hands it out. `said` tells the lead what happened or which rule it met. */
  act(action: LeadAction): Promise<{ ok: boolean; said: string }>
}

export interface LeadRun {
  sent: number
  dropped: number
  refused: number
  /** Code agreed that there is nothing more to find. */
  finished: boolean
  stop: HarnessStop | 'refusals' | 'full'
  error?: string
  costUsd: number
}

/** Jobs one waking may hand out, and refusals after which it is sent back to sleep: it is not getting anywhere. */
export const LEAD_JOBS = 6
export const LEAD_REFUSALS = 5

const SYSTEM = `You lead a case for a privacy service. One person has asked us to find every people-search site that lists them, to get those listings taken down, and to make sure that they stay down. A missed listing leaves their home address online. A stranger's listing taken for theirs is worse.

You work the case step by step from the evidence so far. You are woken when there is something to decide, or when few jobs are left. Look at the case, decide what is worth trying next, hand out jobs with the tools, and stop. You are woken again with the results. You do not need to plan everything now: a small first step whose answer tells you where to go is often better than six guesses.

You see ids and gaps, not values: F1 is a fact (a name, a city, a relative), L1 a listing, D1 something code would do next. Refer to them by id. Code fills in the values, checks every job and judges every listing. You cannot declare that a listing is or is not the person.

How a good investigator works:
- Start where an answer is likely and cheap: sites that answer often, the legal name where the person lives now. Then change one thing at a time: another name, an earlier city.
- Follow what is proven. A listing that is theirs often shows a city or a name nobody gave us (standing "proven", or "lead" when only that listing shows it). That is a new question to put to other sites and to the web.
- Doubt weak results. When a listing fits on little, or two listings disagree, open it, or use challenge to have the saved facts checked afresh by somebody who has not seen your opinion.
- Think about why something failed. A site that turned us away stays closed: nobody gets past a human check here. Go around it with a web search for its listing (site:), and let the person be asked.
- Ask the person only when their answer decides something no page can.
- Drop what is not worth it, and say why. Do not repeat a job that gave its answer.

web_search is a search engine, asked by our own browser. You compose the query from fact ids:
- name (always the person, never a relative) in a spelling; all: facts that must be there; any: facts of which one must be there (OR); sites: only these (site:), up to ${WEB_QUERY_LIMITS.sites} together; not_sites: leave these out; words: extra words.
- A common name must be narrowed: a city, the age, a relative. A rare name can go wide: no city, the open web, to find sites we do not know.
- If a query brought nothing, change it: another spelling, fewer facts, an earlier city, other sites. If it brought too much, add a fact.
- What an engine shows is a lead. It can give a listing's address on a site that is closed to us. It proves nothing by itself.
- There are only a few searches per person. Spend them where a site search cannot reach.

Removal. Once the person said that a listing is theirs, it has to come down, and the case is not over before a look shows that it is gone:
- opt_out sends the site's own form. confirm_link opens the link the site mailed afterwards: without it most sites do nothing.
- A form that was sent is not a listing that is gone. recheck looks at the page: a few days after the form at the earliest, later again if it is still up. When the state says "unclear", nobody knows whether the form went out: look first, nothing is sent before that.
- When a form fails, think about why. Failed to load: it is tried again on a later day. The site asks for a human check or refuses us: it stays closed to us, so go another way. send_letter writes to the company behind the site, where it has an address and no letter yet. hand_over_removal gives the person a card with the page, what to type and a button: their own browser is let in where ours is not.
- hand_over_search does the same for finding: a ready search on a site that is closed to us, which the person opens and answers with the listing's address. It costs them time, so use it for sites where a listing is likely and no engine showed one.
- Do not leave a removal lying. If the right thing is to give a site time, say so with wait and a number of days.
- A listing that comes back is removed again. Think about why it came back: the same owner may run another site.

Every job needs why: one plain line that a colleague would understand, naming the evidence that led to it. It is kept, and the person reads it in their app: no tool names, F1 and L1 only where a value or a listing is meant (code writes them out), and "the person" when you mean them.
If code refuses something, read the reason and try something else. If nothing is worth trying any more, call finish. If you only want to wait for running jobs, stop.`

// ───────────── the case as text ─────────────

const list = (xs: readonly string[]) => xs.join(', ') || 'none'

export function renderCase(v: CaseView): string {
  const facts = v.facts.map((f) => `${f.id} ${f.kind}${f.role ? ` (${f.role})` : ''}, ${f.standing}${f.seenOn.length ? `, seen on ${list(f.seenOn)}` : ''}`)
  const listings = v.listings.map((l) => `${l.id} on ${l.siteId}: ${l.state}. Agrees: ${list(l.agrees)}. Conflicts: ${list(l.conflicts)}. Missing: ${list(l.missing)}. Seen: ${l.seen.replace(/_/g, ' ')}${l.opened ? `, opened ${l.opened}x` : ''}${l.removal ? `. Removal: ${l.removal}` : ''}`)
  const sites = v.sites.map((s) => `${s.id}: ${s.state.replace(/_/g, ' ')}, answers ${s.answers}${s.searches.length ? `. Searched: ${s.searches.join('; ')}` : ''}`)
  const open = v.open.map((d) => `${d.id} ${d.kind} ${d.siteId}${d.nameId ? ` name ${d.nameId}` : ''}${d.cityId ? ` city ${d.cityId}` : ''}${d.listingId ? ` listing ${d.listingId}` : ''} (${d.reason})`)
  const recent = v.recent.map((r) => `${r.what} -> ${r.result}${r.why ? ` | you said: ${r.why}` : ''}`)
  const web = v.web.state === 'on' ? `on, ${v.web.left} searches left. ${v.web.engines.map((e) => `${e.name}: ${e.state}`).join(', ')}` : v.web.state === 'between_rounds' ? 'not now, no search is under way' : v.web.state.replace(/_/g, ' ')
  const part = (title: string, rows: readonly string[]) => `${title}\n${rows.length ? rows.map((r) => `- ${r}`).join('\n') : '- none'}`
  return [
    `The legal name is ${v.name === 'unknown' ? 'of unknown frequency (treat it as common)' : v.name}.`,
    part('Facts', facts),
    part('Listings', listings),
    part('Sites', sites),
    part('Newest results', recent),
    part('Running or waiting', v.running),
    part('What code would do next, best first (you may do something else)', open),
    `Removal in the person's name: ${v.removal}.`,
    `Web search: ${web}.`,
    `Left this round: ${v.left.jobs} jobs, ${v.left.questions} questions to the person.`,
  ].join('\n\n')
}

// ───────────── its tools ─────────────

const Why = z.string().min(8).max(240).describe('One plain line: what evidence led to this')
const Id = z.string().min(1).max(60)
const Ids = (max: number) => z.array(Id).max(max).optional()

const Site = z.object({ site: Id, name: Id.describe('A name fact, like F1'), city: Id.nullable().optional().describe('A city fact, or null for no city'), why: Why })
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
const Wait = z.object({ direction: Id.describe('Like D3'), days: z.number().int().min(1).max(14), why: Why })
const Closed = z.object({ site: Id, why: Why })
const Drop = z.object({ direction: Id.describe('Like D3'), why: Why })
const Finish = z.object({ why: Why })

/** One waking of the lead. */
export async function runLead(o: { harness: AgentHarness; model: string; desk: LeadDesk; maxCostUsd: number; maxJobs?: number; halt?: () => Promise<boolean> }): Promise<LeadRun> {
  const maxJobs = Math.min(o.maxJobs ?? LEAD_JOBS, LEAD_JOBS)
  const out = { sent: 0, dropped: 0, refused: 0, finished: false }
  let over: 'refusals' | 'full' | null = null

  const act = async (action: LeadAction): Promise<{ ok: boolean; result: string }> => {
    if (out.finished || over) return { ok: false, result: 'This waking is over. Stop now.' }
    const r = await o.desk.act(action)
    if (!r.ok) {
      if (++out.refused >= LEAD_REFUSALS) over = 'refusals'
      return { ok: false, result: over ? `${r.said} Too many jobs were refused. Stop now; you will be woken again.` : r.said }
    }
    if (action.do === 'finish') out.finished = true
    else if (action.do === 'drop' || action.do === 'wait') out.dropped++
    else if (++out.sent >= maxJobs) over = 'full'
    return { ok: true, result: over === 'full' ? `${r.said} That was the last job for now. Stop; you will be woken with the results.` : r.said }
  }
  const tool = <T>(name: string, description: string, schema: z.ZodType<T>, to: (args: T) => LeadAction): HarnessTool => ({
    name,
    description,
    schema,
    async execute(raw) {
      const args = schema.safeParse(raw)
      if (args.success) return act(to(args.data))
      if (++out.refused >= LEAD_REFUSALS) over = 'refusals'
      return { ok: false, result: `Not understood: ${args.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ').slice(0, 300)}` }
    },
  })
  const tools: HarnessTool[] = [
    { name: 'look', description: 'Read the case again as it is now.', schema: z.object({}), execute: async () => ({ ok: true, result: renderCase(await o.desk.view()) }) },
    tool('search_site', "Search one people-search site with a name and, where it takes one, a city.", Site, (a) => ({ do: 'search_site', site: a.site, name: a.name, city: a.city ?? null, why: a.why })),
    tool('web_search', 'Ask a search engine. You compose the query from fact ids; code writes it out.', Web, (a) => ({
      do: 'web_search',
      query: { name: a.name, spelling: a.spelling ?? 'first_last', all: a.all ?? [], any: a.any ?? [], sites: a.sites ?? [], notSites: a.not_sites ?? [], words: a.words ?? [] },
      why: a.why,
    })),
    tool('open_listing', "Open a listing's own page. A separate checker reads it, and code judges the listing again.", Listing, (a) => ({ do: 'open_listing', ...a })),
    tool('challenge', 'Have a listing you doubt checked afresh: its page is opened again and read by a checker who does not know your opinion. Once per listing.', Listing, (a) => ({ do: 'challenge', ...a })),
    tool('ask_person', 'Ask the person "Is this you?" about a listing. Code writes the question.', Listing, (a) => ({ do: 'ask_person', ...a })),
    tool('opt_out', "Send a site's own opt-out form for a listing the person said is theirs.", Listing, (a) => ({ do: 'opt_out', ...a })),
    tool('confirm_link', 'Open the confirmation link the site mailed for a listing.', Listing, (a) => ({ do: 'confirm_link', ...a })),
    tool('recheck', "Look at a listing's page again after an opt-out: gone, still there, or not to be seen.", Listing, (a) => ({ do: 'recheck', ...a })),
    tool('send_letter', 'Write to the company behind a listing. Code writes the letter.', Listing, (a) => ({ do: 'send_letter', ...a })),
    tool('hand_over_removal', "Give the person the last step of a removal that our browser cannot take: the site's page, what to type, and a button.", Listing, (a) => ({ do: 'hand_over_removal', ...a })),
    tool('hand_over_search', 'Give the person a ready search on a site that turns our browser away. They hand in the address of the listing they find.', Closed, (a) => ({ do: 'hand_over_search', ...a })),
    tool('wait', 'Leave something code would do next for some days, and say why. It is done then.', Wait, (a) => ({ do: 'wait', ...a })),
    tool('drop', 'Say that something code would do next is not worth it. It is not offered again.', Drop, (a) => ({ do: 'drop', ...a })),
    tool('finish', 'Say that nothing more is worth trying in this round. Code checks whether that is so.', Finish, (a) => ({ do: 'finish', ...a })),
  ]
  const run = await o.harness.run({
    model: o.model,
    system: SYSTEM,
    prompt: `Something changed in the case. This is where it stands.\n\n${renderCase(await o.desk.view())}`,
    tools,
    maxSteps: maxJobs + 6,
    maxToolCalls: maxJobs + LEAD_REFUSALS + 6,
    maxCostUsd: o.maxCostUsd,
    halt: o.halt ?? (async () => false),
    finished: () => out.finished || over !== null,
    onRejected: async () => {
      if (++out.refused >= LEAD_REFUSALS) over = 'refusals'
    },
  })
  return { ...out, stop: over ?? run.stop, ...(run.error ? { error: run.error } : {}), costUsd: run.costUsd }
}
