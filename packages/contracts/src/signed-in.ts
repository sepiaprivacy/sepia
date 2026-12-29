// The signed-in app's own places: What's new, the questions that would help, Reports, and Your information.
//
// All of it acts on the request's profile (your own, or a dependent you manage), like every customer route. How far the news
// was read belongs to the login *and* the profile, so one parent does not mark it for the other.
//
// Every sentence here is written by the server from rows that exist. Two rules hold for all of them:
// - A sentence never holds a date or a day's name. The time stands beside it (`at`), and the app says the day in the reader's own
//   words and time zone. The files are the exception: they are read long after.
// - "Gone" is ours (we opened the page again). "Says it deleted" is the company's word. They are never added up.

import { z } from 'zod'
import type { ComplaintPacket, FormOutcome, ListingFact, ListingShownBy, OnboardingStep, PeopleSearchAttempt, ProofItem, RequestRow, ScanTrigger, SearchOutcome, TaskHandover, WantsFirst } from './index.ts'
import type { FieldUse, LetterKind, PersonalFieldId, ReplyKind } from '@sepia/core'

// ───────────────────────────── What's new ─────────────────────────────

export const NEWS_KINDS = ['page_gone', 'deleted', 'no_record', 'opted_out', 'id_refused', 'refused', 'back', 'search', 'asked', 'letters', 'question', 'failed', 'ours'] as const
export type NewsKind = (typeof NEWS_KINDS)[number]

export interface NewsItem {
  /** Kind, day and the first thing in it. It stays the same when more joins the group. */
  id: string
  /** The newest thing in it. */
  at: number
  /** The oldest: letters and deletions that are new stand as one item, however many days they took. */
  from: number
  kind: NewsKind
  /** How many things it stands for: always `about.length`, except for letters. */
  n: number
  /** Not read yet by this login. */
  unread: boolean
  title: string
  /** One more sentence, or empty. */
  detail: string
  /** What it is about, newest first, each with its own page of the app. Letters name nobody. */
  about: { name: string; to: string }[]
  proof: ProofItem | null
  /** A page of the app that shows the whole thing. */
  to: string
  /** The message to this login that really told all of it. Null: none was sent, also when it was only kept in the app. `discreet`: it said only that there is something to read. */
  email: { id: string; at: number; discreet: boolean } | null
  /** An alert about it went to a phone of this login. */
  alerted: boolean
  /** Kind `asked`, one page, asked for without a question first: "This was not me" (POST …/listings/:id/confirm with `isMe: false`). */
  notMe: string | null
}

/** What comes next, soonest first. `day`: YYYY-MM-DD, a day somebody has to answer by. */
export type NewsComing = { kind: 'answers'; day: string; count: number } | { kind: 'search'; at: number } | { kind: 'letters'; left: number; lastDay: string }

export interface NewsPage {
  /** Everything after this is new. */
  readTo: number
  /** They never marked anything as read: `readTo` is then a week back, or the day of the account. */
  first: boolean
  /** Over all pages. */
  unread: number
  items: NewsItem[]
  /** Send as `before` for the next page. Null: this was the last. */
  before: number | null
  /** On the first page only. */
  coming: NewsComing[]
}

export const NewsQuery = z.object({ before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(100).default(30) })
/** `upTo`: the newest item that was on screen. Left out (older apps): now. It never moves back and never into the future. */
export const NewsSeenInput = z.object({ upTo: z.number().int().positive().optional() })

// ───────────────────────────── What would help ─────────────────────────────

export const ASK_KINDS = [
  'setup', 'sign', 'plan', 'email_bounced', 'payment', // 1: work stands still without it
  'approve_pages', // 2
  'site_needs', // 3
  'place', 'who', // 4: pages that may be the person's
  'browser_step', 'unclear_reply', 'complaint', 'question', // 5
  'birth_year', 'namesake', 'family', 'phones', 'other_names', 'city', // 6: gaps that cost results
  'confirm_email', 'invited', // 7
] as const
export type AskKind = (typeof ASK_KINDS)[number]

/** A page about somebody, as the app shows it in a question or a report. */
export interface PageBrief {
  listingId: string
  siteId: string
  site: string
  domain: string
  url: string
  name: string
  age: number | null
  places: string[]
  relatives: string[]
  /** What the page shows of them. A phone number is only named here, never repeated. */
  shows: ('age' | 'place' | 'phone' | 'family')[]
  picture: string | null
  /** The page was never read: a search engine showed it. */
  shownBy: ListingShownBy | null
  /** What it shows next to what the person gave, while it is asked whether it is theirs. Empty: not compared one by one. */
  facts: ListingFact[]
  /** Why we think it may be them, in sentences. */
  why: string[]
  firstSeenAt: number
  lastSeenAt: number
}

export type AskAction =
  /** A page of the app where it is done. */
  | { type: 'open'; label: string; path: string }
  /** "That is me", "Not me", "I am not sure" for exactly the pages in `Ask.pages` (POST /api/asks/answer). `place`: saved with a yes. */
  | { type: 'pages'; place: { city: string; region: string | null } | null }
  /** Each page has its own yes or no (POST /api/people-search/listings/:id/confirm). */
  | { type: 'approve' }
  /** One detail, saved where it always is: the hints, or the city with the profile. */
  | { type: 'field'; field: PersonalFieldId; label: string }
  /** A card with its own answers (GET /api/tasks/:id, POST /api/tasks/:id/resolve). */
  | { type: 'task'; taskId: string; options: string[]; outcomes: Record<string, string>; handover: TaskHandover | null; link: { label: string; url: string } | null; messageId: string | null }
  /** Our email came back. Saving any notice choice tries it again. */
  | { type: 'email'; address: string }
  | { type: 'resend'; address: string }

export interface Ask {
  /** Stays the same for the same question. */
  key: string
  kind: AskKind
  /** 1 first. Within a rank, the one that settles more pages. */
  rank: 1 | 2 | 3 | 4 | 5 | 6 | 7
  title: string
  /** Why it is asked, from what was really found. */
  why: string
  /** What happens with the answer. */
  effect: string
  /** What happens with "Not me". Kind `place` and `who` only. */
  effectNo: string | null
  /** How many pages it settles, or could. 0: none that we know of. */
  settles: number
  pages: PageBrief[]
  /** Words to mark on those pages. */
  marks: string[]
  do: AskAction
  /** How it can be put away. Empty: work stands still without it, so it stays. */
  putAway: ('month' | 'ever')[]
}

export interface AsksView {
  /** Strongest first. */
  items: Ask[]
  /** Put away and still away: how many, and each with the way back (POST /api/asks/recall). */
  away: number
  put: { key: string; title: string; /** "Do not ask again". */ ever: boolean }[]
  /** Very many people share the name: which detail would narrow it down. Null: there are few, or nothing would. */
  narrow: string | null
}

export const AskPutAwayInput = z.object({ key: z.string().min(3).max(120), for: z.enum(['month', 'ever']) })
export type AskPutAwayInput = z.infer<typeof AskPutAwayInput>
export const AskRecallInput = z.object({ key: z.string().min(3).max(120) })
/** `pages`: the listings that were on screen. Exactly these are answered for, and only if the question still holds them. */
export const AskAnswerInput = z.object({ key: z.string().min(3).max(120), answer: z.enum(['yes', 'no', 'unsure']), pages: z.array(z.string().min(1).max(80)).min(1).max(100) })
export type AskAnswerInput = z.infer<typeof AskAnswerInput>

// ───────────────────────────── Reports ─────────────────────────────

/** Where a page stands today. `up`: nobody has been asked yet. `not_seen`: asked, and the site did not let us look since. */
export type PageStanding = 'maybe' | 'up' | 'next' | 'asked' | 'not_seen' | 'needs_you' | 'stuck' | 'gone' | 'back'

export interface PageToday {
  standing: PageStanding
  /** When it came to that. Null: not known. */
  at: number | null
  said: string
}

export interface SearchSummary {
  id: string
  /** `stopped`: it ended early, on our side or because the name was changed. */
  status: 'running' | 'done' | 'stopped'
  trigger: ScanTrigger
  startedAt: number
  finishedAt: number | null
  /** Sites this search went to or meant to. It is always `answered + noAnswer + waiting`. */
  sites: number
  answered: number
  noAnswer: number
  waiting: number
  /** Pages that showed the person that day, on how many sites. */
  pages: number
  pageSites: number
  /** Of those pages, how many had not been seen by any search before. */
  newPages: number
  /** Of those pages, how many are gone today: we opened each one again. */
  gone: number
  /** Pages of that day that may be theirs and are not answered yet. */
  maybe: number
  /** Two sentences without a date. */
  said: string
}

export interface SearchFinding {
  page: PageBrief
  today: PageToday
  /** The page of its removal, when there is one to tell. */
  to: string | null
}

export interface SearchSite {
  siteId: string
  name: string
  domain: string
  outcome: SearchOutcome | null
  /** What it wants first, when that is why it showed nothing. */
  wants: WantsFirst | null
  at: number | null
  /** What the site was asked for, and what it said: each search of that day. */
  attempts: PeopleSearchAttempt[]
  /** Planned searches of that day it gave no answer to: the result does not speak for them. */
  unanswered: string[]
}

/** `wants_first`: it wants an agreement, an email address, a card or an account first, or sends the search on. `turned_away`: it refused. */
export type NoAnswerWhy = 'human_check' | 'wants_first' | 'turned_away' | 'unreadable' | 'ours'

export interface SearchReport extends SearchSummary {
  lookedFor: { names: string[]; places: string[] }
  /** Single searches made: a site is asked once for each name and place. */
  searches: number
  found: SearchFinding[]
  possible: SearchFinding[]
  /** They answered and showed nobody who fits. That does not prove they hold nothing. */
  nobody: SearchSite[]
  /** They showed somebody who turned out to be somebody else, or whom we did not keep. Nothing of it is left here. */
  others: SearchSite[]
  noAnswerBy: { why: NoAnswerWhy; sites: SearchSite[] }[]
  /** Not reached in this search: put off, or a detail or an account was missing. */
  notReached: SearchSite[]
  /** Search engines asked in this search. */
  engines: { name: string; query: string; outcome: string; at: number }[]
  /** GET: the same as a file to keep. */
  file: string
}

/** A page of a site as we saw it, or what was left of it. */
export interface PageProofView {
  type: 'page'
  url: string | null
  at: number
  /** gone, listed, unreadable, found, shown. */
  outcome: string
  /** The sentence on the page that decided it. */
  answer: string | null
  picture: string | null
  /** One was taken and has been deleted since. Its fingerprint stays. */
  pictureDeleted: boolean
  sha256: string | null
}
export interface FormProofView {
  type: 'form'
  outcome: FormOutcome
  /** Which kinds of detail were typed ("Full legal name"), never the values. Null: not recorded for this one. */
  given: string[] | null
  startUrl: string | null
  finalUrl: string | null
  /** The button that sends it was pressed then. */
  pressedAt: number | null
  answer: string | null
  picture: string | null
}
export interface LetterProofView {
  type: 'letter' | 'reply'
  messageId: string
  from: string
  to: string
  subject: string
  text: string
  /** The words in it we rely on. */
  marks: string[]
  /** A reply only: it passed the check that it really came from the company. */
  verified: boolean | null
  /** A reply only: read, and it counts once we have checked the address it came from. */
  held: boolean
}
export type StoryProof = PageProofView | FormProofView | LetterProofView

/** One dated step of a request, oldest first in a story. */
export interface StoryStep {
  id: string
  at: number
  what: 'found' | 'approved' | 'letter' | 'delivered' | 'bounced' | 'reply' | 'form' | 'link' | 'look' | 'gone' | 'back' | 'answered' | 'failed' | 'filed'
  title: string
  detail: string
  letter?: LetterKind
  reply?: ReplyKind
  proof: StoryProof | null
}

/** One page of a site, from the day it was found. */
export interface PageStory {
  listingId: string
  site: { id: string; name: string; domain: string }
  /** Null: they said it is somebody else, and what it showed was erased. */
  page: PageBrief | null
  today: PageToday
  steps: StoryStep[]
  next: string | null
  /** Asked for without a question first: "This was not me" is offered. */
  notMe: boolean
  file: string
}

/** One company, from the first letter to the end. */
export interface RequestReport {
  request: RequestRow
  /** The answer, and what it rests on. */
  said: [string, string]
  /** How it went out, and under which law. */
  facts: string[]
  steps: StoryStep[]
  next: string | null
  /** Null: still open. */
  endedAt: number | null
  /** The person can tell us what the company answered some other way (`RequestDetail.answers`). */
  answers: Record<string, string>
  complaint: { id: string; companies: number; regulator: string; url: string } | null
  /** An open card about it. */
  taskIds: string[]
  file: string
}

/** Each company is in exactly one of these. */
export const COMPANY_PARTS = ['deleted', 'no_record', 'opted_out', 'in_time', 'late', 'ours', 'needs_you', 'to_write', 'refused', 'unreachable'] as const
export type CompanyPart = (typeof COMPANY_PARTS)[number]

export interface CompanyRow {
  ref: string
  name: string
  site: string
  part: CompanyPart
  said: string
  /** When it came to that: the letter, the answer, or the last change. Null: nothing has happened yet. */
  at: number | null
  dueAt: number | null
  open: boolean
}

export interface ReportsView {
  /** Newest first. */
  searches: SearchSummary[]
  nextSearchAt: number | null
  /** Pages we work on: asked to come down, about to be, or stuck. `askedAt`: null, nobody was asked yet. Open first, then newest. */
  pages: { page: PageBrief; today: PageToday; askedAt: number | null; to: string }[]
  companies: {
    total: number
    /** Of those: written to, by letter or web form. */
    written: number
    /** The counts add up to `total`. Empty ones are left out. */
    parts: { part: CompanyPart; n: number; said: string }[]
    /** Open first, then newest. */
    rows: CompanyRow[]
  }
  complaints: Pick<ComplaintPacket, 'id' | 'regulator' | 'status' | 'createdAt' | 'filedAt'>[]
  /** Mail to their Sepia address that belongs to no request (GET /api/mailbox). */
  unplaced: number
  /** GET /api/progress/report/:kind. */
  longer: ('ninety_days' | 'year')[]
}

// ───────────────────────────── Your information ─────────────────────────────

/** Who gets to see it. The registry of personal fields decides (packages/core/src/fields.ts), and the engines the person allowed. */
export const INFO_GROUPS = ['companies', 'sites', 'insisting', 'nobody'] as const
export type InfoGroupId = (typeof INFO_GROUPS)[number]

export interface InfoItem {
  /** Stays the same for the same value. It says nothing about it. */
  id: string
  field: PersonalFieldId
  label: string
  /** Null: not given. */
  value: string | null
  /** `none`: they said there is none (no relative with their name). */
  status: 'given' | 'missing' | 'none'
  /** One line: what it is for, or where it stands ("Confirmed. In every letter."). */
  note: string
  /** The whole reason, in the registry's words. */
  why: string
  usedFor: FieldUse[]
  /** Who can receive it, one phrase each. */
  sentTo: string[]
  storage: string
  /** Emails only. */
  email: { confirmedAt: number | null; inLetters: boolean; signIn: boolean } | null
  /** Missing, and something real says it would help. */
  helps: string | null
  actions: ('add' | 'change' | 'remove' | 'letters_on' | 'letters_off' | 'resend')[]
  /** What removing it changes. Null: it cannot be removed, and `fixed` says why. */
  removing: string | null
  fixed: string | null
}

export interface InfoGroup {
  id: InfoGroupId
  title: string
  items: InfoItem[]
}

export interface InformationView {
  /** Null: their own. Otherwise the first name of the person it is about. */
  about: string | null
  groups: InfoGroup[]
  signed: {
    required: boolean
    at: number | null
    by: string | null
    revokedAt: number | null
    /** Only the person it is about can allow it again. */
    stoppedAt: number | null
  }
  step: OnboardingStep
  /** The search engines that are asked too, and whether they are for this person. Null: none are, or not for them. The switch is `SearchHintsInput.webSearch`. */
  engines: { names: string[]; on: boolean } | null
  /** What is kept as proof, counted. */
  kept: { letters: number; replies: number; forms: number; pictures: number; searches: number }
  /** Never asked for, never kept. */
  never: string[]
  export: { left: number; perHour: number }
}

/** Who has had one item so far, counted from what went out. */
export interface InfoTrail {
  id: string
  /** Companies a letter with it, or a web form it was typed into, went to. */
  companies: number
  /** Sites that were asked for it, by name. */
  sites: string[]
  firstAt: number | null
  lastAt: number | null
  said: string
  /** The end of a real letter with the words marked: the last one sent, or the first one as it will be. */
  letter: { sent: boolean; at: number | null; company: string; to: string; subject: string; text: string; marks: string[] } | null
}

export const InfoItemInput = z.object({ id: z.string().min(3).max(120) })

export const SIGNED_IN_ROUTES = {
  news: 'GET /api/news', // NewsQuery -> NewsPage
  newsSeen: 'POST /api/progress/seen', // NewsSeenInput -> { ok: true, readTo }
  asks: 'GET /api/asks', // -> AsksView
  answerAsk: 'POST /api/asks/answer', // AskAnswerInput -> AsksView (409 `ask_changed`: the question no longer holds these pages)
  putAwayAsk: 'POST /api/asks/dismiss', // AskPutAwayInput -> AsksView
  recallAsk: 'POST /api/asks/recall', // AskRecallInput -> AsksView (undo)
  reports: 'GET /api/reports', // -> ReportsView
  search: 'GET /api/searches/:id', // -> SearchReport
  searchFile: 'GET /api/searches/:id/file', // -> text/html (attachment), everything in one file
  requestReport: 'GET /api/requests/:ref/report', // -> RequestReport
  requestFile: 'GET /api/requests/:ref/file', // -> text/html (attachment)
  pageStory: 'GET /api/people-search/listings/:id/story', // -> PageStory
  pageFile: 'GET /api/people-search/listings/:id/file', // -> text/html (attachment)
  optOutPicture: 'GET /api/people-search/opt-outs/:id/screenshot', // -> image/png (one run, by its own id)
  information: 'GET /api/information', // -> InformationView
  informationTrail: 'POST /api/information/trail', // InfoItemInput -> InfoTrail (POST: an id never stands in a log)
  removeInformation: 'POST /api/information/remove', // InfoItemInput -> InformationView (409 `cannot_remove`)
} as const
