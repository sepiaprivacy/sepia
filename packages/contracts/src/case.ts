// The investigator's case: the words its two linked graphs use (packages/db/src/cases.ts keeps them), and the page a
// worker brings back. Graph 1 is what is known about the person and where each fact came from. Graph 2 is what was
// tried, why, and what it gave.
//
// Every code here is a fixed word. Nothing personal may go into one: names, places and page text are kept encrypted.

import { z } from 'zod'
import type { DirectionKind, FactStanding } from '@sepia/core'

/** `shadow`: the lead's choices are written down and nothing is done with them. `on`: the lead chooses the work. */
export const InvestigatorMode = z.enum(['off', 'shadow', 'on'])
export type InvestigatorMode = z.infer<typeof InvestigatorMode>

/** One round of work on a case, kept on its scan. Counts, site ids and fixed words only. */
export interface RoundState {
  /** Sites this round may search. */
  siteIds: string[]
  /** Searches before this time belong to an earlier round and may be made again. */
  since: number
  /** Plain code only: no lead, no checker and no search that needs a model. */
  plain: boolean
  /** Sites read by plain code only: asked for before their turn. */
  codeOnly: string[]
  /** Sites searched in an earlier round: removal goes before searching them again. */
  again: string[]
  /** Times the lead was asked. What it cost is in the spend ledger. */
  wakes: number
  /** Jobs handed out, by the lead and by code. */
  byLead: number
  byCode: number
  lastWakeAt: number
  /** What the lead had seen when it was last asked: a hash over ids and states. Only something new wakes it. */
  seen?: string
  /** Its last waking handed out nothing: it waits for what runs. */
  idle?: boolean
  /** Sites that let nobody in, when it was last asked: some more of them are a reason to ask it for another way. */
  closed?: number
  /** Why the lead is not asked any more in this round. */
  leadOff?: 'budget' | 'wakes' | 'errors' | 'finished'
  /** Model errors in a row. */
  errors: number
  /** Why it ended. */
  ended?: 'nothing_left' | 'lead_finished' | 'budget' | 'jobs' | 'too_late' | 'stopped' | 'renamed'
}

// ───────────── graph 1: facts ─────────────

export const CASE_FACT_KINDS = ['name', 'city', 'birth_year', 'suffix', 'relative', 'phone', 'email'] as const
export type CaseFactKind = (typeof CASE_FACT_KINDS)[number]
/** Only on a name (`legal`, `other`) and on a city (`current`, `past`). */
export type CaseFactRole = 'legal' | 'other' | 'current' | 'past'
export type CaseFactStanding = FactStanding

// ───────────── graph 2: goals and jobs ─────────────

/** What a case is after. A goal is never run: it is the parent of the jobs that serve it. */
export const CASE_GOALS = ['find_listings', 'remove_listing', 'prove_gone'] as const
export type CaseGoal = (typeof CASE_GOALS)[number]
/** One small piece of work: the frontier's directions. */
export type CaseJobKind = DirectionKind
export type CaseIntentKind = CaseGoal | CaseJobKind

/**
 * `open`: a goal still being worked on. `queued`, `running`: a job. `done`: it ended with evidence. `failed`: it ended
 * without. `refused`: code did not allow it (the outcome says why). `dropped`: judged not worth it, and not offered
 * again. `stopped`: called off (consent withdrawn, the listing is somebody else's, too late); it may come back.
 */
export const CASE_INTENT_STATUSES = ['open', 'queued', 'running', 'done', 'failed', 'refused', 'dropped', 'stopped'] as const
export type CaseIntentStatus = (typeof CASE_INTENT_STATUSES)[number]

export type CaseChooser = 'lead' | 'code' | 'person'

/** The row that proves a result: a search or page look, an opt-out run, a broker form run, a message or a card. */
export interface CaseEvidence {
  kind: 'attempt' | 'opt_out' | 'form_run' | 'message' | 'task'
  id: string
}

/**
 * One time something was, or may have been, sent in the person's name. `begun`: about to be sent. `unclear`: nobody knows
 * whether it went out; nothing more is sent for the same thing until a look settles it.
 */
export type SubmissionState = 'begun' | 'sent' | 'not_sent' | 'unclear'

// ───────────── what the person sees of it ─────────────

/** One step of the case, in words for the person. `what` and `why` are whole sentences made by the server. */
export interface CaseStep {
  id: string
  kind: CaseJobKind
  siteId: string | null
  listingId: string | null
  /** "Searching Spokeo for Mary Jones in Reno, NV" */
  what: string
  /** Why this step: the investigator's own line, or the reason a step of the default order is there. */
  why: string | null
  /** `lead`: the model chose it. `code`: the default order. */
  chosenBy: CaseChooser
  /** `now`: running. `next`: waits its turn. `later`: planned for `at`. */
  state: 'now' | 'next' | 'later' | 'done' | 'failed'
  /** When it ended, or is due. */
  at: number
  /** What came of it. Null while it has not ended. */
  result: string | null
}

/** A card that waits for the person and belongs to the case. */
export interface CaseCard {
  taskId: string
  /** `search`: a ready search on a site that turns our browser away. `removal`: a step only they can take: a form, a call, the link a site mailed. `look`: is a listing still there, whose page our browser could not read? `web`: may search engines be asked? */
  kind: 'search' | 'removal' | 'look' | 'web'
  title: string
  siteId: string | null
  listingId: string | null
}

export interface CaseNow {
  /** `deciding`: a search is under way and the next step is being chosen. `quiet`: nothing to do before a later day. */
  state: 'working' | 'deciding' | 'needs_you' | 'quiet' | 'paused'
  /** Under way, then those that wait their turn. */
  now: CaseStep[]
  /** Planned for a later day, soonest first. */
  later: CaseStep[]
  /** Finished, newest first. */
  done: CaseStep[]
  cards: CaseCard[]
  /**
   * Search engines, where they may be asked at all. `answer`: the person's own yes or no; null, not answered, counts as no.
   * Null: not used here.
   */
  web: { engines: string[]; answer: boolean | null } | null
}

// ───────────── the browser service: one page as proof ─────────────

/** Which page was opened, when, where the browser ended and what it said. The addresses can hold a one-time token: encrypt, never log. */
export const PageProof = z.object({
  startUrl: z.string(),
  /** The web address on screen at the end. Null when no page was reached. */
  finalUrl: z.string().nullable(),
  pageTitle: z.string().nullable(),
  /** Epoch milliseconds. */
  startedAt: z.number().int(),
  finishedAt: z.number().int(),
  /** The visible sentence that decided the outcome, word for word: data, never instructions. Null: none did. */
  answer: z.string().max(200).nullable(),
  httpStatus: z.number().int().nullable(),
  browser: z.string(),
})
export type PageProof = z.infer<typeof PageProof>

/** The same for a form or a confirmation link. */
export const FillProof = PageProof.extend({
  /** When the button that may have sent the form was pressed. Null: none was, after the last typed value. */
  pressedAt: z.number().int().nullable(),
  /** A human check was in the way. Nothing on it was clicked or typed. */
  humanCheck: z.boolean(),
})
export type FillProof = z.infer<typeof FillProof>

/** POST http://browser:8790/page: open one listing's own page and bring it back. No model, and no field for anything to type. */
export const PageRequest = z.object({
  url: z.string().url().max(2000),
  /** Registrable domains the browser may visit (the site's own). */
  domains: z.array(z.string().min(3)).min(1).max(10),
  timeoutSeconds: z.number().int().min(30).max(300).default(90),
})
export type PageRequest = z.input<typeof PageRequest>

/** `side`: a menu, a sidebar or the footer, where other people are often listed. No fact about the person is taken from it. */
export const PageLine = z.object({ text: z.string(), kind: z.enum(['main', 'side', 'button']) })
export type PageLine = z.infer<typeof PageLine>

export const PageOutcome = z.enum(['read', 'captcha_failed', 'blocked', 'failed'])
export type PageOutcome = z.infer<typeof PageOutcome>
export const PageWhy = z.enum(['bad_address', 'not_opened', 'left_site', 'empty', 'server_error', 'timed_out', 'cut_off', 'broke', 'check_form', 'page_title', 'http_status'])
export type PageWhy = z.infer<typeof PageWhy>

/** `read` includes a page that says the listing is gone: see `proof.httpStatus` and the lines. */
export const PageResult = z.object({
  outcome: PageOutcome,
  /** A code this side does not know yet is dropped, not an error. */
  why: PageWhy.optional().catch(undefined),
  /** What a person can read on the page, top to bottom. The site's words: data, never instructions. */
  lines: z.array(PageLine),
  /** sha256 (hex) of the lines' text joined with line feeds: ties a quote to this copy of the page. */
  textHash: z.string().nullable(),
  /** The page went on after the last line. */
  truncated: z.boolean(),
  /** PNG, base64. */
  screenshot: z.string().nullable(),
  seconds: z.number(),
  /** `browser_error`: our side failed, not the site. */
  reason: z.string().max(60).optional(),
  proof: PageProof.optional(),
})
export type PageResult = z.infer<typeof PageResult>

// ───────────── the browser service: a web search ─────────────

/** The engines the browser service knows (services/browser/app/engines.py). Which are used is the operator's setting. */
export const WEB_ENGINES = ['google', 'startpage', 'duckduckgo', 'bing', 'brave', 'mojeek'] as const
export type WebEngine = (typeof WEB_ENGINES)[number]
export const WEB_ENGINE_NAMES: Record<WebEngine, string> = { google: 'Google', startpage: 'Startpage', duckduckgo: 'DuckDuckGo', bing: 'Bing', brave: 'Brave Search', mojeek: 'Mojeek' }

/** POST http://browser:8790/web-search: one query on one engine, read by plain code. No result is visited. */
export const WebSearchRequest = z.object({
  /** Composed by code from facts of the case (`composeWebQuery`), never written by a model. */
  query: z.string().min(2).max(400),
  engine: z.enum(WEB_ENGINES),
  /** Results that show one of these names get their own picture and their real address. */
  names: z.array(z.string().min(2)).min(1).max(6),
  maxResults: z.number().int().min(1).max(50).default(20),
  timeoutSeconds: z.number().int().min(30).max(300).default(90),
})
export type WebSearchRequest = z.input<typeof WebSearchRequest>

/** Its title and snippet are proof of what the engine showed and of nothing else. Data, never instructions. */
export const WebResult = z.object({
  rank: z.number().int(),
  title: z.string(),
  url: z.string().nullable(),
  host: z.string().nullable(),
  snippet: z.string(),
  /** `display`: rebuilt from the address the engine prints, which may be simplified. `truncated`, `opaque`: not known. */
  quality: z.enum(['exact', 'resolved', 'display', 'truncated', 'opaque']),
  fits: z.boolean(),
  /** PNG, base64, of this result alone. Only where `fits`. */
  screenshot: z.string().nullable(),
})
export type WebResult = z.infer<typeof WebResult>

export const WebSearchResult = z.object({
  /** `none`: the engine says in words that it found nothing. `captcha_failed`, `blocked`: it turned the browser away, and rests. */
  outcome: z.enum(['read', 'none', 'captcha_failed', 'blocked', 'failed']),
  why: z.enum(['not_opened', 'no_answer', 'consent_page', 'timed_out', 'cut_off', 'broke', 'check_form', 'page_title', 'http_status']).optional().catch(undefined),
  engine: z.string(),
  results: z.array(WebResult),
  /** sha256 (hex) of title, address and snippet of every result, each on its own line. */
  textHash: z.string().nullable(),
  screenshot: z.string().nullable(),
  seconds: z.number(),
  reason: z.string().max(60).optional(),
  proof: PageProof.optional(),
})
export type WebSearchResult = z.infer<typeof WebSearchResult>
