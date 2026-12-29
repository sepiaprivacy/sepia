// The contracts every part of Sepia builds against: API shapes (shared by the server, the Expo app and the web
// app), the mail driver, the browser service, the agent runner and the store. Change these only on purpose: several
// packages depend on them.

import { z } from 'zod'
import { FormRecipe, KnownRecipe, RecipeRun } from './form-recipe.ts'
import { FillProof, type CaseNow, type PageRequest, type PageResult, type WebSearchRequest, type WebSearchResult } from './case.ts'
import { FAMILY_PEOPLE, MAX_PEOPLE, validBirthDate, type Channel, type JurisdictionId, type Profile, type ReplyKind, type Request, type RequestState } from '@sepia/core'

export * from './admin.ts'
export * from './site-check.ts'
export * from './case.ts'
export * from './playbook.ts'
export * from './playbook-text.ts'
export * from './playbook-approach.ts'
export * from './admin-playbook.ts'
export * from './form-recipe.ts'
export * from './signed-in.ts'

// ───────────────────────────── Runtime modes ─────────────────────────────

/** dev: Mailpit and test data. self: one person on their own machine, their own mailbox and keys. cloud: hosted, many customers. */
export const Mode = z.enum(['dev', 'self', 'cloud'])
export type Mode = z.infer<typeof Mode>

export const PORTS = { api: 8787, app: 8081, browser: 8790, mailpitSmtp: 1025, mailpitWeb: 8025, postgres: 5432 } as const

// ───────────────────────────── API: onboarding ─────────────────────────────

export const ProfileInput = z.object({
  legalName: z.string().min(2).max(120),
  jurisdiction: z.string() as z.ZodType<JurisdictionId>,
  city: z.string().max(80).optional(),
  region: z.string().max(80).optional(),
  country: z.string().max(80).optional(),
})
export type ProfileInput = z.infer<typeof ProfileInput>

/** `letters: false` keeps the address out of letters to brokers (the sign-in address starts that way). Default true. */
export const AddEmailInput = z.object({ address: z.string().email(), letters: z.boolean().optional() })
export const EmailLettersInput = z.object({ address: z.string().email(), letters: z.boolean() })
export const AuthorizeInput = z.object({
  signedName: z.string().min(2).max(120),
  agree: z.literal(true),
  /**
   * sha256 (hex) of the authorization text the person was shown (GET /api/authorization). Required: a signature with
   * no text behind it, or on other words, is refused.
   */
  textHash: z.string().regex(/^[0-9a-f]{64}$/),
})

export const OnboardingStep = z.enum(['profile', 'emails', 'authorize', 'mailbox', 'approve', 'done'])
export type OnboardingStep = z.infer<typeof OnboardingStep>

export interface KnownEmail {
  address: string
  verifiedAt: number | null
  /** True when letters to brokers list this address. False: it is kept for sign-in only and no broker is told it. */
  letters?: boolean
}

export interface Me {
  mode: Mode
  /** Self mode with AUDIT_ONLY=1: Sepia searches and shows, and can send or submit nothing. Absent: everything is on. */
  auditOnly?: boolean
  user: { id: string; email: string; name: string | null } | null
  customer: {
    legalName: string | null
    jurisdiction: JurisdictionId | null
    city: string | null
    region: string | null
    country: string | null
    knownEmails: KnownEmail[]
    /** How many confirmed addresses letters list. 0: brokers get the name and place only, and may not find the person. */
    lettersEmails: number
    mailbox: string | null
    status: 'onboarding' | 'active' | 'paused'
    onboardingStep: OnboardingStep
    firstLettersApprovedAt: number | null
    authorizedAt: number | null
    /** Set while the authorization is withdrawn: nothing is sent or submitted until a new one is signed. */
    authorizationRevokedAt: number | null
    /**
     * Set when a managed adult stopped everything from their own private link. Only they can allow it again, so the
     * app must not offer the person who manages them to sign or resume.
     */
    stoppedByPersonAt?: number | null
  } | null
  /** The signed-in login's own choice (never a dependent's): email about things that need them and progress. */
  notifications?: NotificationChoices
}

/**
 * What the person approves before anything is sent: the first letter exactly as it will go out, and who the first
 * day's letters go to. Built by the code that sends them (the same queue, profile and template), never by the app.
 */
export interface LetterPreview {
  /** Null when there is no broker left to write to by email. */
  letter: { broker: string; site: string; from: string; to: string; subject: string; body: string } | null
  /** The brokers the next letters go to, in the order they are sent: at most `perDay`. */
  first: { id: string; name: string; site: string }[]
  /** First letters sent per day (LETTERS_PER_DAY). */
  perDay: number
  /** Brokers still to be written to by email. */
  total: number
}

// ───────────────────────────── API: dashboard ─────────────────────────────

/** Where a request sits on the dashboard. */
/**
 * `working`: Sepia's own next step (a web form to fill, a confirmation link to open). `needs_you`: an open card asks
 * the person about it. `stuck`: Sepia could not reach the broker or finish the request, or the broker refused or
 * ignored every letter. `closed`: ended without a removal (no record found, no answer where no law requires one, a
 * complaint the person filed).
 */
export type Group = 'removed' | 'waiting' | 'queued' | 'working' | 'needs_you' | 'stuck' | 'closed' | 'off'

/**
 * A finer reading of where a request sits, for honest counts: `deleted` (the broker says so), `no_record` (they say
 * they found nothing: not a removal), `opted_out`, `waiting`, `with_sepia` (our own next step), `needs_you` (an open
 * card), `unreachable` (no address that takes mail and no form that works), `escalated` (in a complaint packet),
 * `closed` (ended without a removal), `queued`, `off`.
 */
export type RequestStanding = 'deleted' | 'no_record' | 'opted_out' | 'waiting' | 'with_sepia' | 'needs_you' | 'unreachable' | 'escalated' | 'closed' | 'queued' | 'off'

export interface RequestRow {
  ref: string
  brokerId: string
  broker: string
  site: string
  state: RequestState
  label: string
  group: Group
  channel: Channel
  sentAt: number | null
  dueAt: number | null
  overdue: boolean
  standing?: RequestStanding
}

export interface Totals {
  brokersKnown: number
  contacted: number
  /** The broker says it deleted the data, or opted the person out: confirmedDeleted + optedOut. "No record found" is not counted. */
  removed: number
  waiting: number
  queued: number
  /** Requests waiting on the person (an open card names them). */
  needsYou: number
  /** Requests Sepia is stuck on: its own work (a form, a confirmation) or a broker that cannot be reached or refused. */
  stuck: number
  overdue: number
  confirmedDeleted: number
  noRecord: number
  optedOut: number
  /** Sepia's own next step: a web form to fill or a confirmation link to open. Part of `stuck` on older clients. */
  withSepia?: number
  /** No working way to reach the broker (the address bounced and there is no form). */
  unreachable?: number
  /** Refused or ignored through every reminder: a complaint to the regulator is the next step. */
  escalated?: number
  /** Ended without a removal: no answer or a refusal where no law requires more, or a complaint the person filed. `noRecord` is counted apart. */
  ended?: number
}

export interface Task {
  id: string
  ref: string | null
  kind: 'approve_first_letters' | 'unclear_reply' | 'form_blocked' | 'complaint' | 'question' | 'verify_email' | 'confirm_listing' | 'add_detail'
  title: string
  body: string
  /** Choices the person can answer with; empty means acknowledge only. */
  options: string[]
  status: 'open' | 'done' | 'dismissed'
  createdAt: number
  /** The message this card is about (a broker's reply, a confirmation email), readable at GET /api/messages/:id. */
  messageId?: string | null
  /** A page the person may need to open (a site's opt-out page, a broker's form). Always https. */
  link?: { label: string; url: string } | null
  /** One plain sentence per choice: what Sepia does when it is picked. Keyed by the option text. */
  outcomes?: Record<string, string>
  /** Set on a card for a step only the person's own browser can take. */
  handover?: TaskHandover | null
}

/** What the person needs to take a step themselves: the pages, what to type, and where a found address goes. */
export interface TaskHandover {
  /** Pages besides `Task.link`, best first. Always https. */
  links: { label: string; url: string }[]
  /** What to type there, ready to copy. */
  values: { label: string; value: string }[]
  /** Set where the address of a listing they find can be handed in (POST /api/tasks/:id/listing): on this site only. */
  paste: { site: string; domain: string } | null
}

export interface ActivityItem {
  id: string
  at: number
  actor: 'agent' | 'system' | 'user' | 'broker'
  kind: string
  ref: string | null
  summary: string
}

export interface Dashboard {
  generatedAt: number
  totals: Totals
  requests: RequestRow[]
  tasks: Task[]
  activity: ActivityItem[]
  agent: {
    lastRunAt: number | null
    nextRunAt: number | null
    status: 'idle' | 'working' | 'paused'
    /** No letter goes out right now, for anybody. They are queued and go out by themselves. */
    held: boolean
    /** Set while `held` is about letters alone (the month's email plan). Otherwise the operator holds forms and opt-outs too. */
    lettersOnly?: boolean
    /**
     * Something on our side stands still, since when and how much waits for it. `letters`: held for everybody. `forms`: our browser is
     * down. `limit`: the plan's limit on paid work is reached. Null: nothing does. Absent from an older API.
     */
    trouble?: { what: 'forms' | 'letters' | 'limit'; since: number | null; waiting: number } | null
  }
}

export interface RequestDetail {
  request: RequestRow & {
    law: string
    escalation: number
    jurisdiction?: JurisdictionId
    /** false: no law where the person lives gives a right to delete, so the letter is a request and has no legal deadline. */
    binding?: boolean
    /** Where the person can file a complaint themselves. Sepia never files one. */
    regulator?: { name: string; url: string } | null
  }
  /** Open cards about this request, with their choices. */
  tasks?: Task[]
  /**
   * What the person can record from this page (POST /api/requests/:ref/answer), each with what follows: an answer a
   * broker gave them some other way, or a complaint they filed themselves. None of them sends anything.
   */
  answers?: Record<string, string>
  /**
   * The complaint packet this request is in, while it waits to be filed: opened at GET /api/complaints/:id/document
   * and marked filed at POST /api/complaints/:id/filed. Its card on Home can be hidden for weeks, so the request
   * page offers both too. Null when the request is in no open packet.
   */
  complaint?: { id: string; companies: number } | null
  timeline: ActivityItem[]
  messages: {
    id: string
    direction: 'out' | 'in'
    at: number
    from: string
    to: string
    subject: string
    text: string
    classifiedAs: ReplyKind | null
    /** The broker's own words that the classification rests on. */
    quote?: string | null
    /** Inbound only. True: it did not pass the sender check, and the agent did not act on it. */
    unverified?: boolean
    /** Inbound only. True: read, but its outcome waits until Sepia has checked the address it came from. */
    held?: boolean
  }[]
  formRuns: { id: string; at: number; outcome: FormOutcome; screenshotUrl: string | null; notes: string }[]
}

export const ResolveTaskInput = z.object({ answer: z.string().max(2000).optional() })

/** One complaint packet: everything a regulator needs about the brokers that did not comply. The person files it. */
export interface ComplaintPacket {
  id: string
  regulator: string
  /** Where the person files it. */
  filingUrl: string
  status: 'ready' | 'filed' | 'resolved'
  brokers: { ref: string; broker: string; reason: string }[]
  createdAt: number
  updatedAt: number
  filedAt: number | null
}

/** Mail to the person's Sepia address that is not a verified broker reply. Shown so they can read it; never acted on. */
export interface SetAsideMail {
  id: string
  at: number
  from: string
  subject: string
  text: string
  /** Why it was set aside. */
  reason: string
  /** The request it names, if it names one of theirs. */
  ref: string | null
}
export const RequestAnswerInput = z.object({ answer: z.string().min(1).max(200) })
export const PushTokenInput = z.object({ token: z.string().min(10), platform: z.enum(['ios', 'android', 'web']) })
export const DevReplyInput = z.object({ ref: z.string(), text: z.string().min(1), from: z.string().email().optional() })

/**
 * Routes (all JSON, all under /api, cookie or bearer session from Better Auth at /api/auth/*).
 * In `self` mode there is no sign-in: the server binds to localhost and treats every request as the one local user.
 */
export const ROUTES = {
  me: 'GET /api/me',
  profile: 'POST /api/onboarding/profile', // ProfileInput -> Me
  addEmail: 'POST /api/onboarding/emails', // AddEmailInput -> Me (sends a confirmation link)
  confirmEmail: 'GET /api/emails/confirm?token=', // -> redirect to app
  authorize: 'POST /api/onboarding/authorize', // AuthorizeInput -> Me (cloud only; self skips)
  letterPreview: 'GET /api/onboarding/letter-preview', // -> LetterPreview (the first letter as it will be sent, and who goes first)
  approveFirstLetters: 'POST /api/onboarding/approve', // -> Me (starts the agent)
  dashboard: 'GET /api/dashboard', // -> Dashboard
  request: 'GET /api/requests/:ref', // -> RequestDetail
  resolveTask: 'POST /api/tasks/:id/resolve', // ResolveTaskInput -> Task
  emailLetters: 'POST /api/onboarding/emails/letters', // EmailLettersInput -> Me (is this address listed in letters?)
  complaints: 'GET /api/complaints', // -> { packets: ComplaintPacket[] }
  complaintDocument: 'GET /api/complaints/:id/document', // -> text/plain (attachment): the packet to file
  taskPacket: 'GET /api/tasks/:id/packet', // -> the same document, for the complaint card that offers it
  complaintFiled: 'POST /api/complaints/:id/filed', // -> ComplaintPacket (closes its requests)
  mailbox: 'GET /api/mailbox', // -> { messages: SetAsideMail[] }
  mailGenuine: 'POST /api/mailbox/:id/genuine', // -> { ok } (the person vouches for a message that names one of their requests)
  pauseAgent: 'POST /api/agent/pause',
  resumeAgent: 'POST /api/agent/resume',
  runAgent: 'POST /api/agent/run', // dev + self: run a turn now
  pushToken: 'POST /api/push-token', // PushTokenInput (the login's device)
  removePushToken: 'POST /api/push-token/remove', // { token } (on sign-out)
  inboundSes: 'POST /api/inbound/ses', // SNS notification (cloud)
  devReply: 'POST /api/dev/reply', // DevReplyInput (dev only): inject a broker reply
  health: 'GET /api/health',
} as const

// ───────────────────────────── Mail driver ─────────────────────────────

export interface OutboundMail {
  from: string
  to: string
  subject: string
  text: string
  inReplyTo?: string
  references?: string[]
  /**
   * Email to our own customers only (no-reply@NOTIFY_DOMAIN). A letter to a broker is plain text: a driver refuses to
   * send one that carries `html`, `inline`, `unsubscribeUrl` or `stream`.
   */
  html?: string
  /** Pictures inside the message, shown with `cid:<contentId>`. Never loaded from a server, so opening reports nothing. */
  inline?: InlineImage[]
  /** Our one-click address (RFC 8058). The driver puts it in the List-Unsubscribe headers. */
  unsubscribeUrl?: string
  /** `updates`: progress email, kept on a stream of its own so a complaint about one never blocks a sign-in link. */
  stream?: 'updates'
}

export interface InlineImage {
  contentId: string
  filename: string
  contentType: 'image/png'
  /** Base64. */
  content: string
}

export interface InboundMail {
  /** Our mailbox it arrived at. */
  to: string
  from: string
  subject: string
  text: string
  html?: string
  messageId: string
  inReplyTo?: string
  references: string[]
  spf: 'pass' | 'fail' | 'none' | 'unknown'
  dkim: 'pass' | 'fail' | 'none' | 'unknown'
  receivedAt: number
  /** Raw RFC 822 source, kept as evidence. */
  raw: string
  /** The Reply-To address, when the sender set one (a ticket system's per-case address). */
  replyTo?: string
  /** File names of attachments. The files themselves are never opened by the agent. */
  attachments?: string[]
  /**
   * The receiving provider judged it spam. A hint only: a reply that passes the sender check, or names one of the
   * person's requests, is kept all the same. Other mail so marked is dropped unstored.
   */
  spam?: boolean
  /** The receiving provider found a virus in it. Always dropped, never stored. */
  virus?: boolean
}

export interface MailDriver {
  readonly kind: 'mailpit' | 'smtp' | 'ses'
  send(mail: OutboundMail): Promise<{ messageId: string }>
  /** Create (or return) the mailbox for a customer. self mode returns the configured address. */
  provisionMailbox(localPartHint: string): Promise<string>
  /** Pull-based drivers (mailpit, imap) return new mail since the last call; push-based (ses) return []. */
  poll(): Promise<InboundMail[]>
  /** Push-based drivers turn a webhook body into mail. */
  parseWebhook?(body: unknown, headers: Record<string, string>): Promise<InboundMail[]>
}

// ───────────────────────────── Browser service ─────────────────────────────

/** Expiring AWS credentials for the cloud browser only. Sent with a job, never stored or logged. */
export interface CloudCredentials {
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
}

/**
 * How one browser run ended. Decided by code in the browser service from what it observed, never by the model's word.
 * - `submitted`: done, with evidence (the confirmation is on the final page, a screenshot exists).
 * - `unconfirmed`: the form may have been sent but the evidence is missing. Never reported as done, never sent again
 *   at once.
 * - `unavailable`: our side failed (browser, model, queue, network). Not the site's failure: it does not count
 *   against the broker and is tried again soon.
 */
export const FormOutcome = z.enum(['submitted', 'unconfirmed', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed', 'unavailable'])
export type FormOutcome = z.infer<typeof FormOutcome>

/** `form`: find and submit the privacy request form. `confirm`: the page behind a "confirm your request" link. */
export const FillKind = z.enum(['form', 'confirm'])
export type FillKind = z.infer<typeof FillKind>

/**
 * What a required field or step asked for that the run was not given. Only `id_document` and `id_number` are an ID
 * demand; a date of birth, phone number or address is missing data.
 */
export const FormMissing = z.enum(['id_document', 'id_number', 'birth_date', 'birth_year', 'phone', 'street_address', 'postal_code', 'authorization_document', 'account', 'payment', 'other'])
export type FormMissing = z.infer<typeof FormMissing>

/** POST http://browser:8790/fill */
export const FillRequest = z.object({
  url: z.string().url(),
  /** The only values the browser agent may type. Keys are descriptive; the agent maps them to fields. */
  values: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
  /** Plain-language goal, e.g. "Submit a deletion and do-not-sell request". */
  goal: z.string(),
  kind: FillKind.optional(),
  /**
   * One key per attempt at one request. The service runs a key once: a repeat joins the running job or gets its
   * stored result, and `GET /fill/{jobKey}` returns it to a caller whose connection dropped.
   */
  jobKey: z.string().min(8).max(120).regex(/^[A-Za-z0-9_.:-]+$/).optional(),
  model: z.string().optional(),
  timeoutSeconds: z.number().int().min(30).max(900).default(300),
  /** Turned away unstarted when no browser came free in this time. Whether it may go out was asked right before it was sent. */
  startWithinSeconds: z.number().int().min(1).max(900).optional(),
  /**
   * Facts for recognising the right record when a form makes the browser choose one from a list (a people-search
   * opt-out). Read-only: they are never typed, and the typing guard refuses them like any other text outside `values`.
   */
  identify: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  /** Known ways through this form, the best first. Code tries them before any model is asked; a browser service that does not know them ignores them. */
  recipes: z.array(KnownRecipe).max(8).optional(),
  /** What the company is called: taken out of what a new recipe keeps. */
  company: z.array(z.string().max(120)).max(20).optional(),
})
export type FillRequest = z.infer<typeof FillRequest>

/** The record a run chose from a list, as the model reported it. Code checks it against the page and the approved listing. */
export const PickedRecord = z.object({
  url: z.string().nullable(),
  name: z.string(),
  age: z.number().int().nullable(),
  locations: z.array(z.string()),
  relatives: z.array(z.string()),
})
export type PickedRecord = z.infer<typeof PickedRecord>

export const FillResult = z.object({
  outcome: FormOutcome,
  finalUrl: z.string().nullable(),
  /** PNG, base64, of the last page (the confirmation when submitted). */
  screenshot: z.string().nullable(),
  notes: z.string(),
  steps: z.number().int(),
  model: z.string(),
  seconds: z.number(),
  kind: FillKind.optional(),
  /** What the confirmation page said, found word for word on the final page by code. Empty unless submitted. */
  confirmation: z.string().optional(),
  /** Keys of the values that were typed or selected. Never the values themselves. */
  filled: z.array(z.string()).optional(),
  /** A button was pressed after the last typed value: the form may have been sent, whatever the outcome says. */
  submitPressed: z.boolean().optional(),
  missing: z.array(FormMissing).optional(),
  /** A short fixed word for why the run ended as it did (for the operator's list), e.g. `confirmation_not_on_page`. */
  reason: z.string().max(60).optional(),
  /** Model spend for this run in US dollars, as OpenRouter reported it. Null when no cost was reported. */
  costUsd: z.number().nonnegative().nullable().optional(),
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  /** The record the run chose from a list, or null when the form took the listing itself. The model's word. */
  picked: PickedRecord.nullable().optional(),
  /** How many records in that list fitted the `identify` facts. More than one: the run must stop, not choose. */
  fitting: z.number().int().optional(),
  // What the browser service's own code saw, whatever the model reported:
  /** Keys of `values` that were really typed into a page (`listingUrl` when the form was given the listing's link). */
  typedKeys: z.array(z.string()).optional(),
  /**
   * A page of the run printed `picked` (its name with the age, places and relatives reported, and its link if any),
   * and no click of the run was inside another person's row or card.
   */
  pickedOnPage: z.boolean().optional(),
  /**
   * People with the `identify` name on one page of the run: 0 the surname was on no page, 2 or more a list of
   * namesakes. Null or absent when it is not known (a page of the run could not be read): never read that as 0.
   */
  sameNameShown: z.number().int().nullable().optional(),
  /** Clicks the service refused because they were inside the row or card of somebody other than the approved listing. They did not happen. */
  otherRecordClicks: z.number().int().optional(),
  /** Absent from an older browser service, and when the job was cut off so nobody read the last page. */
  proof: FillProof.optional(),
  /** The way a model just went through this form, for the next person. Only from a proven run. One we cannot read never spoils the result. */
  recipe: FormRecipe.optional().catch(undefined),
  /** What became of the recipes that were sent along. */
  recipeRuns: z.array(RecipeRun).optional().catch(undefined),
})
export type FillResult = z.infer<typeof FillResult>

/** What a people-search site's search form may be given. Only these values are ever typed. A name is searched as first and last name, without the middle name. */
export const SearchInputs = z.object({
  fullName: z.string().min(2).max(120),
  firstName: z.string().max(60).optional(),
  lastName: z.string().max(60).optional(),
  city: z.string().max(80).optional(),
  state: z.string().max(40).optional(),
  age: z.string().max(10).optional(),
})
export type SearchInputs = z.infer<typeof SearchInputs>

/**
 * POST http://browser:8790/search — search one people-search site for a person and return the candidate listings.
 * Never creates accounts, never pays, never submits anything but the site's search, never types anything but `inputs`.
 */
export const SearchRequest = z.object({
  /** The results page (a filled-in search URL) or the site's search page. */
  url: z.string().url(),
  /** Registrable domains the browser may visit (the site's own). The url's host must be on one of them. */
  domains: z.array(z.string().min(3)).min(1).max(10),
  inputs: SearchInputs,
  /** Most candidates to return (each one gets its own screenshot). */
  maxCandidates: z.number().int().min(1).max(40).default(5),
  /** How many of the first candidates get their own page opened for a screenshot (default 10). */
  maxScreenshots: z.number().int().min(0).max(10).optional(),
  /** Instead of searching: open these listing pages and return their text and a screenshot. No model. */
  readUrls: z.array(z.string().url()).max(10).optional(),
  model: z.string().optional(),
  timeoutSeconds: z.number().int().min(30).max(600).default(240),
  /** False: plain code only, no model whatever happens. Default true. */
  useAi: z.boolean().optional(),
})
export type SearchRequest = z.infer<typeof SearchRequest>

/**
 * `none` only when the page says in words that it has no results for the searched name. A page that merely shows
 * nothing is `failed`, a human check is `captcha_failed`, a refusal (access denied, too many requests) is `blocked`.
 */
export const SearchOutcome = z.enum(['found', 'none', 'blocked', 'captcha_failed', 'failed'])
export type SearchOutcome = z.infer<typeof SearchOutcome>

/** One listing as the site shows it. Extracted by the model, validated by the service, matched by code. */
export const SearchCandidate = z.object({
  listingUrl: z.string().url(),
  name: z.string(),
  age: z.number().int().nullable(),
  locations: z.array(z.string()),
  relatives: z.array(z.string()),
  phones: z.array(z.string()),
  /** PNG, base64, of the listing page (or null when it could not be taken). */
  screenshot: z.string().nullable(),
})
export type SearchCandidate = z.infer<typeof SearchCandidate>

/**
 * Why a search gave no answer, or how a human check or a refusal was recognised when no sentence on the page said so.
 * `not_opened`: no page was reached. `timed_out`, `cut_off`: it took too long. `broke`: our browser stopped with an error.
 * `no_model`: only a model could have read the page, and there was none. `no_answer`: the page was read and says nothing
 * known as an answer. `captcha_box`: a CAPTCHA box is on it. `no_link`: people were listed, without a page of their own to
 * open. `check_form`, `page_title`, `http_status`: that, and no sentence, showed what the page is.
 * `wants_agreement`, `wants_email`, `wants_card`, `wants_account` (outcome `blocked`): the site shows nothing before somebody accepts a legal
 * agreement, gives an email address or a payment card, or makes an account. Sepia does none of these for a person. `left_site`: it sent the
 * search on to another company, and that page was not opened.
 */
export const SearchWhy = z.enum([
  'not_opened', 'timed_out', 'cut_off', 'broke', 'no_model', 'no_answer', 'captcha_box', 'no_link', 'check_form', 'page_title', 'http_status',
  'wants_agreement', 'wants_email', 'wants_card', 'wants_account', 'left_site',
])
export type SearchWhy = z.infer<typeof SearchWhy>

/** The site let us in and wants something first that Sepia gives for nobody, or it sends the search on. Not a refusal and not a human check. */
export const WANTS_FIRST = ['wants_agreement', 'wants_email', 'wants_card', 'wants_account', 'left_site'] as const
export type WantsFirst = (typeof WANTS_FIRST)[number]
/** What such a site did, as one sentence about it for the person. */
export const WANTS_SAID: Record<WantsFirst, string> = {
  wants_agreement: 'It wants a legal agreement accepted first.',
  wants_email: 'It wants an email address first.',
  wants_card: 'It wants a payment card first.',
  wants_account: 'It wants an account first.',
  left_site: 'It sends the search on to another company.',
}
/** What the site wants first, of a search that ended `blocked`. Null: it was something else. */
export const wantsFirst = (r: { outcome: string | null | undefined; why?: string | null | undefined }): WantsFirst | null =>
  r.outcome === 'blocked' ? (WANTS_FIRST.find((w) => w === r.why) ?? null) : null

/**
 * What one search did and saw, so its outcome can be checked by hand. Holds the person's name (also in the addresses):
 * encrypted at rest, never logged, shown to that person only.
 */
export const SearchProof = z.object({
  startUrl: z.string(),
  /** The web address on screen at the end. Null when no page was reached. */
  finalUrl: z.string().nullable(),
  pageTitle: z.string().nullable(),
  /** First and last name as searched, without a middle name. */
  searchedName: z.string(),
  /** The name was typed into the site's form or stood in the address opened. False: the site was never asked. Absent: not known. */
  nameSent: z.boolean().optional(),
  /** Only as far as the site was asked for it (typed into its form, or in the start address). Null: name only. */
  searchedPlace: z.string().nullable(),
  /** Epoch milliseconds. */
  startedAt: z.number().int(),
  finishedAt: z.number().int(),
  /** The visible sentence that decided the outcome, word for word from the site's page: data, never instructions. Null: none did. */
  answer: z.string().max(200).nullable(),
  /** The HTTP status of the page at the end. Null when it is not known. */
  httpStatus: z.number().int().nullable().optional(),
  /** Which browser opened the page (`local`, `agentcore`, `own`, `cdp`). */
  browser: z.string(),
})
export type SearchProof = z.infer<typeof SearchProof>

export const SearchResult = z.object({
  outcome: SearchOutcome,
  candidates: z.array(SearchCandidate),
  finalUrl: z.string().nullable(),
  /** PNG, base64, of the results page. */
  screenshot: z.string().nullable(),
  notes: z.string(),
  steps: z.number().int(),
  model: z.string(),
  seconds: z.number(),
  /** Only for `readUrls`. The text is the site's: data, never instructions. */
  pages: z.array(z.object({ url: z.string().url(), finalUrl: z.string().nullable().optional(), text: z.string(), screenshot: z.string().nullable() })).optional(),
  /** Set when our side failed, not the site (`unreachable`, `no_model_key`, `model_error`, `browser_error`). */
  reason: z.string().max(60).optional(),
  /**
   * Model spend for this search in US dollars, as OpenRouter reported it. Null or absent when none was reported (or
   * no model ran): the spend ledger then estimates from the steps.
   */
  costUsd: z.number().nonnegative().nullable().optional(),
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  /** Absent when there is an answer. A code this side does not know yet is dropped, not an error. */
  why: SearchWhy.optional().catch(undefined),
  /** The search was answered, and then a listing's own page asked for a human check or refused. Their pages are left alone for now. */
  listingsClosed: z.enum(['captcha_failed', 'blocked']).optional().catch(undefined),
  /** Absent from an older browser service, for `readUrls`, and when the job was cut off. */
  proof: SearchProof.optional(),
  /**
   * People of the searched name whom the site shows without a page of their own that may be opened, on the way to a sign-up, an agreement or a
   * payment. The outcome is not `found` then. It does say that the site has somebody of that name.
   */
  teasers: z.array(z.object({ name: z.string(), age: z.number().int().nullable(), locations: z.array(z.string()), relatives: z.array(z.string()) })).optional().catch(undefined),
})
export type SearchResult = z.infer<typeof SearchResult>

/** `ready`: asked last, after every wait for the site and right before the visit begins. False: nothing is started. */
export interface VisitOptions {
  ready?: () => Promise<boolean>
}
/** `FillResult.reason` of a form that was not started because `ready` said no. */
export const NOT_READY = 'not_ready'
/** Thrown by a visit that only looks, when `ready` said no. */
export class NotReadyError extends Error {
  constructor() {
    super('the visit is not wanted any more')
  }
}

export interface BrowserClient {
  fill(req: FillRequest, o?: VisitOptions): Promise<FillResult>
  /** People-search scan of one site. Optional so older clients and stubs still satisfy the contract. */
  search?(req: SearchRequest, o?: VisitOptions): Promise<SearchResult>
  /** One listing's own page, read without a model. Optional for the same reason. */
  page?(req: PageRequest, o?: VisitOptions): Promise<PageResult>
  /** One query on one search engine, read without a model. Optional for the same reason. */
  webSearch?(req: WebSearchRequest, o?: VisitOptions): Promise<WebSearchResult>
}

// ───────────────────────────── Agent ─────────────────────────────

export type AgentTrigger =
  | { type: 'tick' }
  | { type: 'inbound'; messageId: string }
  | { type: 'deadline'; ref: string }
  | { type: 'task_resolved'; taskId: string }
  | { type: 'user'; note?: string }

export interface AgentTurnResult {
  userId: string
  trigger: AgentTrigger
  toolCalls: { tool: string; ok: boolean; summary: string }[]
  model: string
  costUsd: number | null
  nextWakeAt: number | null
}

/** Everything the agent may read or change, implemented by @sepia/db for real and in memory for tests. */
export interface Store {
  getProfile(userId: string): Promise<(Profile & { userId: string; firstLettersApprovedAt: number | null; paused: boolean }) | null>
  listRequests(userId: string): Promise<Request[]>
  getRequest(userId: string, ref: string): Promise<Request | null>
  saveRequest(userId: string, request: Request): Promise<void>
  addMessage(userId: string, m: { ref: string | null; direction: 'out' | 'in'; mail: OutboundMail | InboundMail; messageId: string; classifiedAs?: ReplyKind; quote?: string }): Promise<string>
  /**
   * Inbound mail not yet handled by the agent, with the verdict of the authenticity check. `authentic` false: it never
   * reaches the model (`ref` may still name the request it claims to be about). `provisional`: signed and on our thread
   * but from a sender not approved for that broker yet. `classifiedAs`: already read; code applies it without a model.
   */
  unhandledInbound(userId: string): Promise<{ id: string; ref: string | null; mail: InboundMail; authentic: boolean; reason?: string; provisional?: boolean; classifiedAs?: ReplyKind; quote?: string }[]>
  markHandled(userId: string, messageId: string): Promise<void>
  /** Message-IDs of letters we sent, mapped to their request ref (for thread matching). */
  sentMessageIds(userId: string): Promise<Map<string, string>>
  /**
   * Record one browser run for a request. `run.url` is the address it started from; `run.jobKey` is the key the job was
   * sent with, and a second record with the same key is the same run (stored once).
   */
  addFormRun(userId: string, ref: string, result: FillResult, run?: { url?: string; jobKey?: string }): Promise<string>
  /** `quiet`: no notification is sent for it. */
  addTask(userId: string, t: Omit<Task, 'id' | 'status' | 'createdAt'>, opts?: { quiet?: boolean }): Promise<string>
  addEvent(userId: string, e: Omit<ActivityItem, 'id' | 'at'> & { data?: unknown }): Promise<void>
  /** Schedule a future agent wake-up (deadline timers, follow-ups). */
  scheduleWake(userId: string, at: number, trigger: AgentTrigger): Promise<void>
}

export interface AgentRunner {
  /**
   * `signal`: abort it to stop the turn before its next step (the API does when it can no longer be sure this is the
   * only turn running for the customer). The turn then rejects; what it had not finished stays due.
   */
  runTurn(userId: string, trigger: AgentTrigger, opts?: { signal?: AbortSignal }): Promise<AgentTurnResult>
}

// ───────────────────────────── Accounts, households and profiles ─────────────────────────────
//
// Registration comes first: in cloud/dev every customer route needs a signed-in user. A *profile* is one person
// whose data we remove (legal name, emails, mailbox, requests). A *user* is a login. Every user owns one profile (their
// own). A *household* groups profiles under one plan, which covers as many people as it was bought for.
//
// Tenancy rules, enforced by the API on every request and covered by tests:
// - A request acts on exactly one profile: the caller's own, or the one named in the `X-Sepia-Profile` header.
// - You may act on a profile only if it is yours, or it is a *dependent* (a minor or someone you manage with their
//   consent who has no login) in a household where you are owner or admin.
// - Other adults in your household keep their own data private: owners and admins see only their progress totals
//   (HouseholdMember.totals), never their letters, replies, emails or tasks.
// - An adult joins only by accepting an invite with their own login, and signs their own authorization.

export const PROFILE_HEADER = 'X-Sepia-Profile'

export type HouseholdRole = 'owner' | 'admin' | 'member'

export interface HouseholdMember {
  profileId: string
  /** Legal name once set up; null until the person completes their profile. */
  name: string | null
  role: HouseholdRole
  kind: 'adult' | 'dependent'
  status: 'invited' | 'active'
  /** Invite email (only shown to owner/admin while the invite is pending). */
  inviteEmail: string | null
  isMe: boolean
  /** True when the caller may open this profile (own profile, or a dependent they manage). */
  canManage: boolean
  onboardingStep: OnboardingStep | null
  totals: Pick<Totals, 'contacted' | 'removed' | 'waiting' | 'needsYou'> | null
  /** A dependent's relationship to the person who manages them (shown only to those who manage them). */
  relationship?: 'child' | 'managed_adult' | null
  /**
   * false: the owner's plan is on and covers fewer people than are set up, and this person is not one of them, so
   * nothing new is sent for them. Told only to the person and to those who manage the household. Absent: covered, or
   * there is no plan that could cover anybody.
   */
  covered?: false
  /**
   * Pages of people-search sites that show them: still up, gone (we opened each again), and those that may be theirs. Only where
   * `canManage`: what is found of another adult is theirs alone.
   */
  pages?: { up: number; gone: number; maybe: number }
  /** The first thing that waits for an answer about them, and how many do. Only where `canManage`. Null: nothing does. */
  asks?: { n: number; title: string } | null
}

export interface Household {
  id: string
  name: string
  plan: 'free' | PaidPlan
  /** How many people the owner's plan covers, the owner included. There can be more members than that after the plan was made smaller. */
  seats: number
  members: HouseholdMember[]
  /**
   * A place is free and somebody waits for one, but the plan has had its people and one replacement in the last 12 months
   * already (`seat_year_limit`). The place opens to them a year after somebody left.
   */
  placeHeld?: true
  /**
   * Dependents removed from the household whose data is still held (owner and admins only). Each can be restored or
   * deleted for good; one left alone is deleted automatically at `deleteAt`.
   */
  removed?: { profileId: string; name: string | null; removedAt: number; deleteAt: number }[]
}

export const CreateHouseholdInput = z.object({ name: z.string().min(1).max(80) })
export const InviteInput = z.object({ email: z.string().email(), role: z.enum(['admin', 'member']).default('member') })
export const AcceptInviteInput = z.object({ token: z.string().min(16) })
/**
 * The statement an adult agrees to when they add someone they act for. One text, here, for the app (which shows it)
 * and the API (which stores it): what is kept as "what was agreed to" is never words a client sent. Change the
 * wording only together with the version.
 */
export const ATTESTATION_VERSION = '2026-12-22'
export const ATTESTATION_TEXT: Record<'child' | 'managed_adult', string> = {
  child: "I am this child's parent or legal guardian, and I have the legal right to ask companies to delete their personal information on their behalf. I understand Sepia will act in their name based on this statement, and that making it falsely may be unlawful.",
  managed_adult:
    'I am legally authorized to act for this adult (for example under a power of attorney or guardianship), or this adult has asked me in writing to manage this for them. I understand Sepia will act in their name based on this statement, and that making it falsely may be unlawful.',
}

export const DependentInput = z.object({
  legalName: z.string().min(2).max(120),
  relationship: z.enum(['child', 'managed_adult']),
  /** The guardian/manager confirms they have the right to act for this person. */
  attest: z.literal(true),
  /** Which version of `ATTESTATION_TEXT` the client showed. The API stores its own text, and refuses another version. */
  statementVersion: z.string().min(1).max(40),
})

export const HOUSEHOLD_ROUTES = {
  household: 'GET /api/household', // -> Household | null (null when you are in none)
  createHousehold: 'POST /api/household', // CreateHouseholdInput -> Household (you become owner)
  invite: 'POST /api/household/invites', // InviteInput -> Household (emails an invite link; owner/admin only)
  revokeInvite: 'DELETE /api/household/invites/:profileId', // -> Household
  acceptInvite: 'POST /api/household/invites/accept', // AcceptInviteInput -> Household (signed-in invitee)
  addDependent: 'POST /api/household/dependents', // DependentInput -> Household (owner/admin only)
  removeMember: 'DELETE /api/household/members/:profileId', // -> Household (owner/admin; members may remove themselves)
  leave: 'POST /api/household/leave', // -> null
} as const

// ───────────────────────────── Your data: export and deletion ─────────────────────────────
//
// Export acts on the request's profile (tenancy as everywhere: your own, or a dependent you manage via
// X-Sepia-Profile). Account deletion acts only on the signed-in login's *own* account and ignores the header.
// A guardian permanently deletes a dependent through the household route with `?purge=1`.
//
// Error codes (409 unless noted): `owner_must_transfer_or_remove` (you own a household with other adults or pending
// invites in it), `dependents_need_confirmation` (you own a household whose only other people are dependents you
// manage: send `deleteDependents: true` to delete their data too), `export_rate_limited` (429), `invalid_input` (400).

/** Typed confirmation for deleting your own account. */
export const DeleteAccountInput = z.object({
  confirm: z.literal('DELETE'),
  /** Required when you own a household whose other people are all dependents you manage: they are deleted too. */
  deleteDependents: z.boolean().optional(),
  /**
   * Required while a paid plan is set to renew: deleting the account does not cancel a subscription bought in the
   * App Store, Google Play or on the web. The person confirms they know (409 `subscription_active` otherwise).
   */
  subscriptionAcknowledged: z.boolean().optional(),
})
export type DeleteAccountInput = z.infer<typeof DeleteAccountInput>

/** Typed confirmation for permanently deleting a dependent's data. */
export const PurgeProfileInput = z.object({ confirm: z.literal('DELETE') })
export type PurgeProfileInput = z.infer<typeof PurgeProfileInput>

export interface AccountDeleted {
  deleted: true
  /** Profiles deleted: you, plus any dependents deleted with you. */
  profiles: number
  at: number
  /** Days encrypted database backups that may still hold the data are kept before they expire. */
  backupRetentionDays: number
  /**
   * Set when a subscription is still renewing: deleting the account does not cancel it. Sepia cannot cancel a store's
   * subscription, so the person is told where to (also by email). `store` is the BillingSource it was bought in.
   */
  subscription?: { store: string; managementUrl: string | null; message: string }
}

/** Exports per profile per hour. */
export const EXPORTS_PER_HOUR = 3

export const ACCOUNT_ROUTES = {
  exportData: 'GET /api/account/export', // -> application/zip (Content-Disposition: attachment), acting profile
  deleteAccount: 'DELETE /api/account', // DeleteAccountInput -> AccountDeleted (own account; every session ends)
  purgeDependent: 'DELETE /api/household/members/:profileId?purge=1', // PurgeProfileInput -> Household (owner/admin; dependents only)
} as const

// ───────────────────────────── Your account: details, emails, authorization, messages, notices ─────────────────────────────
//
// All of these act on the request's profile (your own, or a dependent you manage) except `notifications` and
// `sessions`, which belong to the signed-in login.
//
// The legal name is locked once the authorization is signed: `changeName` changes it only together with a new
// signature on the text for the new name (the old authorization is kept as superseded). City, state and emails can
// be changed freely. Error codes (409 unless noted): `name_locked`, `authorization_changed` (the text shown is no
// longer the text that would be stored: fetch it again), `authorization_required`, `name_change_limit` (429),
// `email_rate_limited` (429), `sign_in_email` (the address belongs to another kind of use), `not_found` (404).

/** Days a dependent removed from a household is kept before being deleted automatically. */
export const REMOVED_DEPENDENT_DAYS = 30

export const EditProfileInput = z.object({
  jurisdiction: z.string() as z.ZodType<JurisdictionId>,
  /** null or empty clears it. */
  city: z.string().max(80).nullable().optional(),
  region: z.string().max(80).nullable().optional(),
  country: z.string().max(80).nullable().optional(),
})
export type EditProfileInput = z.infer<typeof EditProfileInput>

export const EmailAddressInput = z.object({ address: z.string().trim().max(254).email() })

/** A new legal name, signed for in the same step (cloud and dev). Self mode needs only `legalName`. */
export const ChangeNameInput = z
  .object({
    legalName: z.string().min(2).max(120),
    signedName: z.string().min(2).max(120).optional(),
    agree: z.literal(true).optional(),
    /** sha256 (hex) of the authorization text the person was shown (POST /api/authorization/preview). */
    textHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  })
  // A signature always names the text it was made on.
  .refine((v) => !v.signedName || !!v.textHash, { path: ['textHash'], message: 'Required with a signature' })
export type ChangeNameInput = z.infer<typeof ChangeNameInput>

export const AuthorizationPreviewInput = z.object({ legalName: z.string().min(2).max(120) })

export interface SignedAuthorization {
  signedAt: number
  signedName: string
  version: string
  /** The exact text that was on screen. null only for a signature made before Sepia stored the text. */
  text: string | null
  /** Set when a guardian signed for this person. */
  onBehalfOf: string | null
  relationship: 'child' | 'managed_adult' | null
}

export interface AuthorizationView {
  /** false when you run Sepia yourself: no authorization is needed. */
  required: boolean
  version: string
  /** The text to sign now for this profile, dated today. */
  text: string
  /** sha256 (hex) of `text`: send it back when signing, so what is stored is what was shown. */
  textHash: string
  /** The name that has to be typed: the person's legal name, or the guardian's own for a dependent. */
  signerName: string | null
  current: SignedAuthorization | null
  revokedAt: number | null
  /** Every signature and withdrawal, oldest first. */
  history: { kind: 'signed' | 'revoked' | 'superseded'; at: number; version: string }[]
}

/** The first letters as they will really be sent: order, count and the identifiers each letter lists. */
export interface FirstLetters {
  /** Letters that go by email, in sending order; the first `perDay` go on day one. */
  first: { brokerId: string; name: string; site: string; email: string | null }[]
  perDay: number
  /** Requests queued in all (emailed letters and web forms). */
  total: number
  byEmail: number
  byForm: number
  /** Confirmed addresses every letter lists. Empty: letters carry the name and place only. */
  emails: string[]
  /** Addresses added but not confirmed yet: not in letters until they are. */
  unconfirmed: string[]
  /** false: this profile has no plan that sends letters (the free audit). */
  removal: boolean
  /** Letters are held for everyone (Dashboard.agent.held): approving queues them, and none goes out today. */
  held: boolean
  /** Self mode: opt-outs that also start with the approval, for listings the person said are theirs. */
  optOuts?: number
}

export interface MessageRow {
  id: string
  /** The request it belongs to; null for mail that matched none (a people-search confirmation, unverified mail). */
  ref: string | null
  broker: string | null
  direction: 'out' | 'in'
  at: number
  from: string
  to: string
  subject: string
  preview: string
  /** Inbound only: it passed the sender check. false: treat its links with care. */
  verified: boolean | null
  classifiedAs: ReplyKind | null
}

export interface MessageDetail extends MessageRow {
  text: string
  /** https links found in the text. The app shows them; it never opens one by itself. */
  links: string[]
}

/**
 * How often Sepia writes about the work (docs/customer-updates.md):
 * `right`: mornings in the first two weeks when there is news, then weekly, then monthly after 90 days.
 * `everything`: as it happens, at most three a day. `daily`: weekday mornings when there is news. `weekly`: always, on the
 * same day. `needs_me`: only questions the person alone can answer.
 * Email about signing in, security and the plan is not part of this and always comes.
 */
export const UPDATE_PACES = ['right', 'everything', 'daily', 'weekly', 'needs_me'] as const
export type UpdatePace = (typeof UPDATE_PACES)[number]

/** The login's own choices about being written to (never a dependent's: they have no login). */
export interface NotificationChoices {
  /** false: no email about the work at all. Every message is still kept in the app. */
  email: boolean
  /**
   * false: updates about the work are not switched on for this login yet (CUSTOMER_UPDATES). Then only what needs the
   * person is written, whatever pace is chosen, so an app offers no pace. Left out by an older API: they are on.
   */
  updates?: boolean
  pace?: UpdatePace
  /** Emails say only that there is something to read: neutral subject and sender, no logo, no numbers. Alerts are off. */
  discreet?: boolean
  /** Alerts on the phone, by kind. Whether this phone gets any is the phone's own registration. */
  push?: { needsYou: boolean; results: boolean }
  /** The IANA name in use, and whether the app reported it (`false`: worked out from the state or country). */
  timeZone?: { name: string; known: boolean }
  /** Our email does not reach the sign-in address any more. */
  trouble?: { at: number; why: 'bounced' | 'complaint' } | null
}

/** Every field is optional: only what is sent is changed. `{ email }` alone is what older apps send. */
export const NotificationsInput = z
  .object({
    email: z.boolean().optional(),
    pace: z.enum(UPDATE_PACES).optional(),
    discreet: z.boolean().optional(),
    push: z.object({ needsYou: z.boolean().optional(), results: z.boolean().optional() }).optional(),
    timeZone: z.string().max(64).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to change' })
export type NotificationsInput = z.infer<typeof NotificationsInput>

// ───────────────────────────── Progress: what was done, and what the person was told ─────────────────────────────
//
// GET /api/progress is the whole progress page of one profile: your own, or a dependent you manage. Every number is
// counted from the database at that moment, by the same functions that write the emails, so the page and an email never
// say two different things. `said`: who a result rests on. "company": they wrote it. "checked": Sepia read the page itself.

export type UpdateKind =
  | 'welcome' | 'half_way' | 'audit_ready' | 'day_one' | 'not_yet' | 'note' | 'first_answer' | 'first_deletion' | 'first_gone' | 'last_gone'
  | 'needs_you' | 'week' | 'month' | 'ninety_days' | 'year' | 'ours' | 'late_answer'

/** One counted line. `n` null: a sentence without a number in front. */
export interface UpdateLine {
  n: number | null
  text: string
  /** What `n` is part of: drawn as a line that fills up. */
  of?: number
  /** The same count on day one, beside `n` today. */
  was?: number
  /** A day, or what the line of a receipt is about. Stands in front of the text. */
  label?: string
}

export interface UpdateSection {
  title: string
  lines: UpdateLine[]
  /**
   * How it is set, when it is more than a list. `receipt`: what went out, line by line with labels. `change`: two dated
   * moments, before and after. `dates`: days somebody has to answer by. `figure`: the first line's number, set large.
   */
  look?: 'receipt' | 'change' | 'dates' | 'figure'
}

/**
 * The page as a drawing: one mark for each company on the list. `open`: not written to yet. `struck`: written to, still
 * waiting. `gone`: the company says it deleted the person. `faint`: ended or stuck in any other way; never drawn as gone.
 * `pagesUp`, `pagesGone`: people-search pages that showed the person; gone only when Sepia read the page again itself.
 */
export interface PageMarks {
  open: number
  struck: number
  /** Of `struck`: companies that said they deleted the person in an earlier round, and were asked again since. */
  again?: number
  gone: number
  faint: number
  pagesUp: number
  pagesGone: number
}

/** A message as it was written. The email is this, laid out; discreet mode sends a neutral one instead. */
export interface UpdateMessage {
  kind: UpdateKind
  subject: string
  /** Two tones: ink, then grey. */
  headline: [string, string]
  /** The first sentence. With the subject and the headline it is all a locked phone shows, so it says nothing about the person. */
  intro: string
  sections: UpdateSection[]
  paragraphs: string[]
  /** `path`: a page of the app, opened after sign-in. */
  button: { label: string; path: string } | null
  /** Small print after the button. */
  after?: string[]
  /** It leads with questions only the person can answer: discreet mode says that much, and nothing else about it. */
  asks?: true
  /** Drawn from the numbers of that moment. null: this message has no drawing. */
  marks: PageMarks | null
  /** For the reports: the drawing on day one, beside `marks`. */
  before?: PageMarks | null
}

export interface UpdateRow {
  id: string
  at: number
  kind: UpdateKind
  subject: string
  headline: [string, string]
  /** false: kept here only, because of the person's choice or because no email reaches them. */
  emailed: boolean
}

export interface UpdateDetail extends UpdateRow {
  message: UpdateMessage
}

/** One real thing behind a number, newest first. */
export interface ProofItem {
  /** `letter`, `reply`: open GET /api/messages/:id. `form`: the request page. `page`: a people-search listing. */
  kind: 'letter' | 'reply' | 'form' | 'page'
  id: string
  at: number
  ref: string | null
  /** The company or site. */
  who: string
  said: 'company' | 'checked' | null
  /** What it shows, in one plain line. */
  text: string
  /** A reply only: the company's own words the result rests on. */
  quote?: string | null
  /** The picture from when the page still showed the person, or a form's confirmation. null: none was kept. */
  picture?: string | null
  /** A page only: the picture from when it was opened again. */
  after?: string | null
}

export interface ProgressStanding {
  /** Companies on the list (skipped ones are not on it). */
  list: number
  written: number
  answered: number
  /** They say they deleted the person's data. */
  deleted: number
  optedOut: number
  noRecord: number
  /** Written to, and the date they were asked to answer by has not passed. */
  waiting: number
  /** Written to, and that date has passed. */
  overdue: number
  /**
   * Of `waiting` and `overdue` together: companies that let the first date pass without a final answer. How many of them
   * have a reminder, and how many the final notice after it. The rest get theirs next.
   */
  passed: number
  reminded: number
  noticed: number
  /** Sepia's own next step: a form, a confirmation link. */
  withSepia: number
  /** We could not reach the company or finish the request. */
  unable: number
  /** Of these: companies that want something we do not hand over, such as an ID. No fix is coming for them. */
  unableForGood: number
  /** Refused, or silent through every letter. */
  refused: number
  /** Still to be written to. */
  toWrite: number
  /** People-search pages that are the person's: confirmed, or a sure match. */
  pages: number
  pagesGone: number
  pagesUp: number
}

/**
 * Written to, and the first date they were asked to answer by has not passed. The one number behind "still have time to answer", in the
 * emails, on Home and in Reports.
 */
export const stillInTime = (s: Pick<ProgressStanding, 'waiting' | 'overdue' | 'passed'>): number => s.waiting + s.overdue - s.passed

export interface ProgressView {
  generatedAt: number
  timeZone: string
  /** Written from today's numbers, never a message's headline: "this week" would be true for one day only. null: nothing to count yet. */
  headline: [string, string] | null
  standing: ProgressStanding
  marks: PageMarks
  /** One per company on the list, for the drawing and for the plain list beside it. */
  companies: { ref: string; name: string; mark: 'open' | 'struck' | 'gone' | 'faint'; label: string }[]
  /** Counted since `since`: the last time this page was marked as seen, or the last 7 days the first time. */
  recent: { since: number; lines: UpdateLine[] }
  proof: ProofItem[]
  next: {
    /** Days on which companies have been asked to answer by, soonest first. */
    dates: { day: string; count: number }[]
    lastSearch: { at: number; sites: number } | null
    nextSearchAt: number | null
    /** First letters still to go, and about when the last one goes at today's pace. null: nothing is going out. */
    letters: { left: number; perDay: number; lastDay: string } | null
  }
  /** What did not work, said plainly. */
  unable: { ref: string; name: string; label: string }[]
  /** Every message to this login, newest first. Empty while a dependent's profile is open: messages belong to the login. */
  updates: UpdateRow[]
  /** Reports that can be opened now. */
  reports: ('ninety_days' | 'year')[]
}

/** The 90-day and the yearly report, counted now from the record itself (letters, replies, pages), not from today's states alone. */
export interface ProgressReport {
  kind: 'ninety_days' | 'year'
  from: number
  to: number
  message: UpdateMessage
  /** With names, for the person's own copy. The app leaves these out of the copy "to show somebody". */
  confirmations: { ref: string; company: string; at: number; quote: string | null }[]
  pages: { id: string; site: string; goneAt: number }[]
  months: { month: string; letters: number; answered: number; deleted: number; pagesGone: number }[]
}

export const PROGRESS_ROUTES = {
  progress: 'GET /api/progress', // -> ProgressView
  progressSeen: 'POST /api/progress/seen', // NewsSeenInput -> { ok: true, readTo } (moves the login's marker for this profile)
  update: 'GET /api/progress/updates/:id', // -> UpdateDetail (the login's own messages only)
  report: 'GET /api/progress/report/:kind', // -> ProgressReport (409 `too_early` before its day)
  stopUpdates: 'GET|POST /api/updates/stop?token=', // public: a page with one button; POST turns updates off (RFC 8058)
} as const

/** The page every update opens. The same address for everybody, so it says nothing about who followed a link. */
export const PROGRESS_PATH = '/progress'

/** A signed-in device, from Better Auth's sessions. */
export interface SessionRow {
  id: string
  current: boolean
  createdAt: number
  /** A short description of the browser or phone ("Safari on iPhone"), never the raw user agent. */
  device: string
  /** The address it signed in from, shortened ("203.0.113.x"). */
  ipHint: string | null
}

/** What a managed adult sees through their private link: what is done in their name, and one way to stop it. */
export interface SharedView {
  name: string | null
  managedBy: string | null
  status: 'onboarding' | 'active' | 'paused'
  authorization: { signedAt: number; signedBy: string; text: string | null } | null
  totals: Pick<Totals, 'contacted' | 'confirmedDeleted' | 'noRecord' | 'optedOut' | 'waiting'>
  requests: { broker: string; label: string; sentAt: number | null }[]
  /** Set while the person's own stop stands: they asked for everything to stop, and have not allowed it again. */
  stoppedAt: number | null
  expiresAt: number
}

export const ShareViewInput = z.object({ email: z.string().trim().max(254).email() })
export const ShareTokenInput = z.object({ token: z.string().min(32).max(200) })
/** Days a managed adult's private link works before a new one has to be sent. */
export const VIEW_LINK_DAYS = 90

export const PROFILE_ROUTES = {
  editProfile: 'POST /api/profile', // EditProfileInput -> Me (city, state: re-points unsent letters after a move)
  changeName: 'POST /api/profile/name', // ChangeNameInput -> Me (a new signature with the new name)
  removeEmail: 'POST /api/emails/remove', // EmailAddressInput -> Me (future letters stop listing it)
  resendEmail: 'POST /api/emails/resend', // EmailAddressInput -> Me (a fresh confirmation link)
  authorization: 'GET /api/authorization', // -> AuthorizationView
  previewAuthorization: 'POST /api/authorization/preview', // AuthorizationPreviewInput -> AuthorizationView (text for a new name)
  revokeAuthorization: 'POST /api/authorization/revoke', // -> Me (stops all new work; recorded)
  firstLetters: 'GET /api/onboarding/first-letters', // -> FirstLetters
  messages: 'GET /api/messages', // -> MessageRow[] (newest first)
  message: 'GET /api/messages/:id', // -> MessageDetail
  task: 'GET /api/tasks/:id', // -> Task (with messageId, link and outcomes)
  requestAnswer: 'POST /api/requests/:ref/answer', // RequestAnswerInput -> RequestDetail (one of RequestDetail.answers)
  notifications: 'POST /api/notifications', // NotificationsInput -> Me (the login's own choice)
  sessions: 'GET /api/account/sessions', // -> SessionRow[]
  signOutEverywhere: 'POST /api/account/sessions/revoke', // -> { ok: true } (every other device is signed out)
  restoreDependent: 'POST /api/household/members/:profileId/restore', // -> Household (owner/admin)
  shareView: 'POST /api/household/members/:profileId/share', // ShareViewInput -> { ok: true } (emails a private read-only link)
  sharedView: 'POST /api/shared', // ShareTokenInput -> SharedView (no sign-in: the token is the key)
  sharedStop: 'POST /api/shared/stop', // ShareTokenInput -> SharedView (stops everything done in their name; nobody else can restart it)
  sharedStart: 'POST /api/shared/start', // ShareTokenInput -> SharedView (the person lifts their own stop; a new signature is still needed)
} as const

// ───────────────────────────── People-search: audit scan and opt-outs ─────────────────────────────
//
// The free audit searches the top people-search sites for the profile, keeps a screenshot of every listing found,
// and (with the customer's approval of each listing) submits the site's own opt-out form. All routes act on the
// request's profile (X-Sepia-Profile, as everywhere).
//
// PEOPLE_SEARCH_MODE (env; the operator can override it per profile with a script, customers cannot):
//   approve  the hosted default: the customer confirms "that's me" for each listing, then Sepia submits the opt-out,
//            opens the confirmation link, keeps evidence, and re-scans. A person is asked beyond that only for a step
//            Sepia cannot do yet (a phone call/SMS, an account: `needs`) or when several records on a site could be
//            them (`needs: pick`). An opt-out that keeps failing goes to the operator, not to the person. An ID
//            demand is never a hand-off: it is refused in writing and escalated like a letter's.
//   dry_run  the default outside the hosted service: search and screenshot; never submit anything
//   auto     operator only, one profile at a time, never an environment default: sure matches are approved without
//            asking; everything else as in approve.

export const PeopleSearchMode = z.enum(['dry_run', 'approve', 'auto'])
export type PeopleSearchMode = z.infer<typeof PeopleSearchMode>

export type MatchVerdict = 'match' | 'possible' | 'no'

export const LISTING_STATUSES = ['found', 'confirmed', 'rejected', 'submitted', 'awaiting_email', 'opted_out', 'removed', 'reappeared', 'manual', 'failed', 'id_refused'] as const
/**
 * found: matched, waiting for a decision ("Is this you?"). confirmed: approved (by the customer, or auto for a sure
 * match); opt-out due. rejected: not them. submitted: opt-out submitted, nothing more expected. awaiting_email:
 * submitted, the site's confirmation email is expected (with a retry time: the site's page did not confirm the submit,
 * and it is tried once more then if no email came). opted_out: the site confirmed the request by link, which is
 * not yet proof that the listing is gone. removed: proven gone (its own page was read and no longer shows the
 * person). reappeared: found again after it was removed (re-submitted, already approved). manual: blocked on a step Sepia cannot
 * do yet, named in `needs` (phone, account), or waiting for a detail the site's opt-out requires and the person has not
 * given (birthYear, birthDate); the listing keeps its approval and data so it resumes once that is solved. failed: Sepia
 * gave up (the form kept failing, the site never confirmed, or the listing stayed up). Never a card for the customer:
 * the operator is alerted, and a scan still reads the listing's page to see whether it is gone. id_refused: the site demanded an ID document; refused
 * in writing and escalated through the letters where a law applies, otherwise recorded.
 */
export type ListingStatus = (typeof LISTING_STATUSES)[number]

/**
 * A step Sepia cannot do yet. These are resumable blockers, not dead ends: the listing keeps its approval, URL and
 * opt-out evidence, and a future driver (agentic phone/SMS on a per-customer number; managed site accounts in an
 * encrypted vault) picks up listings in `manual` with these `needs` and resumes the opt-out without searching again.
 * `birthYear` / `birthDate`: the site's opt-out requires it (catalog `formRequires`) and the person has not added it;
 * saving it resumes the opt-out at once.
 * `pick`: the site's opt-out showed more than one record that could be the person, or the record the browser chose
 * could not be confirmed as the approved listing. Sepia never guesses; more details (a birth year, a relative) let it
 * tell the records apart and try again.
 */
/** What a listing's removal waits for. `site`: the site turns Sepia's browser away, so the person sends the form. */
export type ListingNeeds = 'phone' | 'account' | 'birthYear' | 'birthDate' | 'pick' | 'site'

/** `audit`: the free scan. Plain code only, on the sites it can read; it never calls a model. */
export type ScanTrigger = 'manual' | 'scheduled' | 'retry' | 'audit'

export interface PeopleSearchListing {
  id: string
  siteId: string
  listingUrl: string
  name: string
  age: number | null
  locations: string[]
  relatives: string[]
  verdict: MatchVerdict
  reasons: string[]
  status: ListingStatus
  /** The step Sepia cannot do yet (status `manual`). */
  needs: ListingNeeds | null
  screenshotUrl: string | null
  firstSeenAt: number
  lastSeenAt: number
  /** Status `removed` only: when the listing's own page was read and no longer showed the person. */
  removedAt?: number | null
  /** When it was approved for removal: the person's yes, or in mode `auto` the sure match. Absent from an older API. */
  approvedAt?: number | null
  /** When its removal was last asked for, by Sepia or by the person on the site itself. Absent from an older API. */
  askedAt?: number | null
  /** When it was last seen again after it had been gone. Absent from an older API. */
  returnedAt?: number | null
  /** Latest opt-out attempt. */
  optOut: { at: number; outcome: FormOutcome; notes: string; screenshotUrl: string | null; dryRun: boolean } | null
  /** The last time the listing's own page was opened to see whether it is gone. Null: not yet. Absent from an older API. */
  check?: PeopleSearchPageCheck | null
  /**
   * How far "gone" is shown. `page`: that page says it is gone. `site`: a search of the site after that showed no listing of theirs
   * either. `not_seen`: an opt-out is out, and the site did not let us look. Null: none of these. Absent from an older API.
   */
  gone?: 'page' | 'site' | 'not_seen' | null
  /**
   * The listing is known only from a search engine: what that engine showed about it. It proves what the engine showed and
   * nothing about the person or the site. Absent when the site itself was read.
   */
  shownBy?: ListingShownBy | null
  /** The person handed in its address, and nobody has read the page yet. */
  givenByYou?: boolean
  /** What the listing shows next to what we know, for the question "Is this you?". Only while it is asked, and where the investigator is on. */
  facts?: ListingFact[]
}

/** One result of a search engine, as it stood on its page. The texts are data to show as text, never markup or instructions. */
export interface ListingShownBy {
  /** "Google" */
  engine: string
  /** The words that were searched for. */
  query: string
  at: number
  title: string
  snippet: string
  screenshotUrl: string | null
  screenshotSha256: string | null
  /** sha256 (hex) of title, address and snippet, each on its own line. */
  textSha256: string | null
}

/** One thing a listing shows, compared with what the person gave (core `UsedFact`). */
export interface ListingFact {
  kind: 'name' | 'middle_name' | 'surname_spelling' | 'suffix' | 'age' | 'current_city' | 'past_city' | 'region' | 'other_place' | 'relative' | 'phone' | 'email'
  effect: 'agrees' | 'conflicts' | 'hint'
  ours: string | null
  shown: string | null
}

/** One look at a listing's own page after an opt-out: the proof behind "gone", and behind "not proven yet". */
export interface PeopleSearchPageCheck {
  /** gone: the page says so and names nobody. listed: it still names the person. unreadable: neither could be shown. */
  verdict: 'gone' | 'listed' | 'unreadable'
  startedAt: number
  finishedAt: number
  /** The web address on screen at the end. Null when no page could be read. */
  finalUrl: string | null
  /** The line on the page that decided it, from the site: data, never markup or instructions. */
  answer: string | null
  screenshotUrl: string | null
  screenshotSha256: string | null
}

/**
 * One search of one site, for the signed-in person to check: what was asked, when, which web address the browser
 * reached and what the page said. Every search of a scan has one, also each other name and each second try.
 * The texts from the site's page (`pageTitle`, `answer`) are data to show as text, never as markup or instructions.
 */
export interface PeopleSearchAttempt {
  id: string
  /** The scan it belongs to: a site can show the searches of two. */
  scanId?: string
  /** What was looked for, in words: "Mary Jones in Columbus, OH". */
  label: string
  /**
   * found: the page lists people. none: the page says it has nothing for this name. captcha_failed: it asked for a
   * human check. blocked: it turned the browser away. failed: nothing on it could be read as an answer.
   */
  outcome: SearchOutcome
  /** The browser ended on a page of the site itself. False: the site was not reached, or it sent the browser elsewhere. */
  reached: boolean
  /** Sepia's own browser or model was down: this says nothing about the site. */
  ours: boolean
  startUrl: string
  finalUrl: string | null
  pageTitle: string | null
  searchedName: string
  /** False: the search was never sent, the site stopped before it. Null: not known. */
  nameSent?: boolean | null
  /** Null: the site was asked for the name only, or the browser service did not say. */
  searchedPlace: string | null
  startedAt: number
  finishedAt: number
  /** The sentence on the page that decided the outcome. Null: there was none, or it was deleted with the screenshot of a page that listed people. */
  answer: string | null
  /** Why there is no answer, or how the page was recognised without a sentence. Null: nothing to add. */
  why?: SearchWhy | null
  httpStatus?: number | null
  /** Which browser opened the page. Null when the browser service did not say. */
  browser: string | null
  /** Null: none was taken, or it has been deleted (30 days, or when a newer scan has its own). */
  screenshotUrl: string | null
  /** sha256 (hex) of the PNG at `screenshotUrl`, as it was taken. It outlives the screenshot. */
  screenshotSha256: string | null
}

export interface PeopleSearchSiteRow {
  siteId: string
  name: string
  domain: string
  /** found: a likely match; possible: someone who may be you; not_found: searched, nothing of yours; error: the search failed; skipped: cannot be searched without an account; pending: not searched yet. */
  status: 'found' | 'possible' | 'not_found' | 'error' | 'skipped' | 'pending'
  note: string
  searchedAt: number | null
  /** What the site was searched for in the latest scan: "Mary Jones in Columbus, OH", then other names and past cities. */
  searched?: string[]
  /** Planned searches of the same round that gave no answer (refused, not readable) or were not made. The result does not cover them. */
  unanswered?: string[]
  resultsScreenshotUrl: string | null
  /**
   * How the site's latest search ended (`PeopleSearchAttempt.outcome`), whatever `status` says: a site can hold a
   * listing from before and ask for a human check today. Null: not searched, or it waits. Absent from an older API.
   */
  outcome?: SearchOutcome | null
  /** With `outcome` blocked: what the site wants before it shows anything. Null: it refused, or it is not that. */
  wants?: WantsFirst | null
  /** The searches behind it, in the order they ran, from the site's newest scan (and the scan of `outcome`, when that is another). Empty for searches made before Sepia kept them. */
  attempts?: PeopleSearchAttempt[]
  /** Sepia's own browser or model was down for the search of `outcome`: it says nothing about the site. */
  ours?: boolean
  /**
   * A newer search that could not be read and does not replace the result: `outcome`, `searchedAt` and the listings are
   * from the search before it. The counts of how sites answered go by this one. Null: the result is the latest search's.
   */
  latest?: { outcome: SearchOutcome; at: number; ours: boolean; wants?: WantsFirst | null } | null
  /** The site's opt-out needs something we cannot automate (account, phone call). */
  manualOptOut: boolean
  optOutUrl: string | null
  listings: PeopleSearchListing[]
}

export interface PeopleSearchReport {
  mode: PeopleSearchMode
  scan: { id: string; status: 'running' | 'done' | 'failed'; trigger: ScanTrigger; startedAt: number; finishedAt: number | null; sitesSearched: number; sitesTotal: number } | null
  /** When the next scheduled scan is due: the first site's turn (docs/spend-limits.md). It can start later, because removal goes first. */
  nextScanAt: number | null
  /**
   * `removed`: listings proven gone (their own page was read and no longer shows the person). `checking`: opt-outs sent
   * to the site and not yet proven gone. `optedOut` is the old name for `removed`, kept for older clients.
   */
  totals: {
    sites: number
    found: number
    possible: number
    notFound: number
    optedOut: number
    removed?: number
    checking?: number
    /**
     * How the latest search of each site ended (`PeopleSearchSiteRow.latest`, else `outcome`): together, every site that
     * was searched. `answered`: it showed people, or said that it has nothing for the name. `wantsFirst`: it wants an agreement, an
     * email address, a card or an account first, or sends the search on. `turnedAway`: it refused. `notSearched`: Sepia's own browser or
     * model was down.
     */
    answered?: number
    humanCheck?: number
    wantsFirst?: number
    turnedAway?: number
    couldNotRead?: number
    notSearched?: number
  }
  sites: PeopleSearchSiteRow[]
  /** What the investigator does for this person, now and next. Null or absent: it is not on for them, and scans run as before. */
  case?: CaseNow | null
}

/**
 * Optional details that make matching sharper, and the birth details a few sites' opt-outs require. Never ID numbers,
 * documents or photos. A full date of birth (YYYY-MM-DD) is kept only to give it to a site whose opt-out requires it
 * (catalog `formRequires`); its year stands in for `birthYear`. On save, a field left out keeps its value and null
 * clears it.
 */
export const SearchHintsInput = z.object({
  birthYear: z.number().int().min(1900).max(2030).nullable().optional(),
  birthDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
    .refine((s) => validBirthDate(s), 'Not a real date of birth')
    .nullable()
    .optional(),
  otherNames: z.array(z.string().min(2).max(120)).max(5).nullable().optional(),
  pastCities: z.array(z.object({ city: z.string().min(1).max(80), region: z.string().max(40).optional() })).max(10).nullable().optional(),
  relatives: z.array(z.string().min(2).max(120)).max(10).nullable().optional(),
  phones: z.array(z.string().min(7).max(40)).max(5).nullable().optional(),
  /**
   * Has a relative the same first and last name (a father, a son, a cousin)? `birthYear` is that relative's, if known: it
   * rules out the listings that are theirs. The relative is never searched for. Absent: not answered.
   */
  sameNameRelative: z.object({ has: z.boolean(), birthYear: z.number().int().min(1850).max(2030).nullable().optional() }).nullable().optional(),
  /** `false`: no search engine is asked about them. Absent or `true`: they are, for people with removal, where the service uses any. */
  webSearch: z.boolean().nullable().optional(),
})
export type SearchHintsInput = z.infer<typeof SearchHintsInput>

export const ConfirmListingInput = z.object({ isMe: z.boolean() })

/** Answers on a confirm_listing task, and the one answer on a hand-off task. */
export const LISTING_ANSWERS = { yes: "Yes, that's me", no: 'Not me', done: 'I did it' } as const
/** Further answers on a card that hands a step to the person's own browser. */
export const HANDOVER_ANSWERS = { couldNot: 'It did not work', nothing: 'I found nothing there', skip: 'Skip this site' } as const
/** What the person saw on a listing's page that our own browser could not read. */
export const LOOK_ANSWERS = { gone: 'It is gone', up: 'It is still there', unsure: 'I could not tell' } as const
/** The address of a listing the person found themselves. */
export const PasteListingInput = z.object({ url: z.string().trim().min(8).max(2000) })
export type PasteListingInput = z.infer<typeof PasteListingInput>

export const PEOPLE_SEARCH_ROUTES = {
  peopleSearch: 'GET /api/people-search', // -> PeopleSearchReport
  startScan: 'POST /api/people-search/scan', // -> PeopleSearchReport (queues a scan; 409 scan_running)
  searchAttemptScreenshot: 'GET /api/people-search/attempts/:id/screenshot', // -> image/png (PeopleSearchAttempt.screenshotUrl)
  confirmListing: 'POST /api/people-search/listings/:id/confirm', // ConfirmListingInput -> PeopleSearchReport
  pasteListing: 'POST /api/tasks/:id/listing', // PasteListingInput -> Task (a card with handover.paste; 400 when the address is not a listing on that site)
  listingScreenshot: 'GET /api/people-search/listings/:id/screenshot', // -> image/png
  resultsScreenshot: 'GET /api/people-search/sites/:siteId/screenshot', // -> image/png (latest results page)
  optOutScreenshot: 'GET /api/people-search/listings/:id/opt-out/screenshot', // -> image/png (latest opt-out attempt)
  coverage: 'GET /api/people-search/coverage', // -> { catalog, active, searchable, auditSites: string[], auditSources, checkedAt } (counted from the catalog)
  hints: 'GET /api/people-search/hints', // -> SearchHintsInput (what was saved)
  saveHints: 'POST /api/people-search/hints', // SearchHintsInput -> { ok: true, ruledOut } (merged: omitted fields keep their value; ruledOut: unanswered listings the details ruled out, no longer in the report)
} as const

// ───────────────────────────── Billing: plans and the one entitlement per account ─────────────────────────────
//
// RevenueCat is the single source of entitlements on iOS, Android and the web (docs/billing.md). The App User ID is the
// Better Auth user id, so a purchase on one platform unlocks the others. The API caches the state (webhook + REST
// reconcile) and enforces it: without a paid plan an account gets the audit (people-search scan and report) but no
// removal (letters, forms, opt-outs). BILLING_MODE=beta (the default) treats every account as paid.

/** There is one plan. It is sold for 1 to `MAX_PEOPLE` people, and `people` says which size an account has. */
export type PaidPlan = 'sepia'

/** The plan as people read it: "Sepia Privacy", "Sepia Privacy for 3 people". */
export const planName = (people: number): string => (people > 1 ? `Sepia Privacy for ${people} people` : 'Sepia Privacy')

/** The marker in a product id, a package id and an entitlement that says how many people: none for one person. */
const size = (people: number) => (people === 1 ? 'sepia' : `sepia_${people}`)

/**
 * What RevenueCat calls a plan. Every product grants `sepia` ("removal is on"), and one for more than one person grants
 * `sepia_<people>` too. That second one is how the size is known for a product whose id says nothing, such as Stripe's
 * `prod_…` ids. `family` was the plan for four people: never sold, still read.
 */
export const ENTITLEMENTS = { sepia: 'sepia', family: 'family' } as const
export const entitlementsFor = (people: number): string[] => (people === 1 ? [ENTITLEMENTS.sepia] : [ENTITLEMENTS.sepia, size(people)])

/**
 * The store product (and RevenueCat package) for a plan of this size. Apple and Google sell a subscription once, with no
 * quantity, so each size is a product of its own in one group: `sepia_yearly`, `sepia_2_yearly` … `sepia_10_yearly`.
 */
export const productId = (people: number): string => `${size(people)}_yearly`
/** The same on Google Play: a subscription for each size, each with the base plan `yearly`. */
export const playProductId = (people: number): string => `${size(people)}:yearly`
/**
 * The same in Stripe, for the web. Never the App Store's id: RevenueCat keys a customer's subscriptions by product id, so
 * somebody with both would have one hide the other. Stripe's own ids (`prod_…`) are turned into these (apps/api/src/stripe.ts).
 */
export const webProductId = (people: number): string => `${productId(people)}_web`

export type BillingMode = 'beta' | 'live'
/**
 * How a plan is paid. Only `yearly` is sold. `monthly` stays so that a monthly purchase that arrives anyway (an old
 * product, a mistake in a store) is recognised and works at the slower pace (docs/billing.md, "Pacing").
 */
export type BillingPeriod = 'monthly' | 'yearly'

export interface ProductPlan {
  plan: PaidPlan
  people: number
  period: BillingPeriod | null
}

/** "sepia_3", "sepia-3:yearly", "com.sepiaprivacy.sepia_3.yearly" -> 3. Never more than a plan can cover. */
function sizeIn(id: string): number {
  const n = Number(id.match(/(?:^|[^a-z0-9])sepia[_-](\d+)(?![a-z0-9])/)?.[1])
  return n >= 1 ? Math.min(MAX_PEOPLE, n) : 1
}

/**
 * The size and period of a store product (or RevenueCat package) id. Accepts the ids in docs/billing.md on every
 * store: `sepia_2_yearly` (App Store, web), `sepia_2:yearly` (Google Play subscription + base plan), and close variants
 * (`sepia_annual`). A `family` id is four people. A monthly id (`sepia-monthly`) is read too, though no such product is
 * sold. null: the id says nothing about our plan (Stripe's `prod_…`; the API knows those from STRIPE_PRODUCTS).
 */
export function productPlan(productId: string | null | undefined): ProductPlan | null {
  if (!productId) return null
  const id = productId.toLowerCase()
  const people = /family/.test(id) ? FAMILY_PEOPLE : /sepia|privacy/.test(id) ? sizeIn(id) : null
  if (!people) return null
  const period: BillingPeriod | null = /year|annual|p1y|12m/.test(id) ? 'yearly' : /month|p1m/.test(id) ? 'monthly' : null
  return { plan: 'sepia', people, period }
}

/** How many people the entitlements an account has are for: the biggest of them. null: none of them is ours. */
export function entitledPeople(ids: readonly string[] | null | undefined): number | null {
  const sizes = (ids ?? []).flatMap((id) => (id === ENTITLEMENTS.family ? [FAMILY_PEOPLE] : /^sepia(_\d+)?$/.test(id) ? [sizeIn(id)] : []))
  return sizes.length ? Math.max(...sizes) : null
}
/**
 * active: renews. cancelled: will not renew, in effect until it expires. billing_issue: a payment failed; in effect
 * during the store's grace period. paused: (Google Play) paused from the next renewal. expired, refunded: ended.
 */
export type EntitlementStatus = 'none' | 'active' | 'cancelled' | 'billing_issue' | 'paused' | 'expired' | 'refunded'
/** `code`: given free by an access code, for a set time. It never renews and never charges (docs/billing.md). */
export type BillingSource = 'app_store' | 'play_store' | 'web' | 'promotional' | 'other' | 'code'

/**
 * A subscription that gives no plan now and can still charge the card. `unpaid`: its renewal was not paid, and the store
 * goes on trying. `refunded`: the money went back and the subscription was never canceled, so it renews (Stripe only).
 */
export interface StillBilled {
  why: 'unpaid' | 'refunded'
  source: BillingSource
}

/**
 * The longest a store goes on trying to charge for a renewal: two months at Stripe, 60 days at Apple and Google. After
 * that a subscription nobody canceled is over.
 * https://docs.stripe.com/billing/revenue-recovery/smart-retries, https://developer.apple.com/documentation/storekit/reducing-involuntary-subscriber-churn
 */
export const STORE_RETRY_MS = 62 * 86_400_000

export interface BillingStatus {
  mode: BillingMode
  /** The account's own plan in effect now ('free' when none, or when it ended). */
  plan: 'free' | PaidPlan
  /** How many people that plan covers, this account included. 0 without a plan. */
  people: number
  period: BillingPeriod | null
  status: EntitlementStatus
  /** Where it was bought: manage or cancel it there (managementUrl). */
  source: BillingSource | null
  productId: string | null
  /** A plan for fewer people, or another period, that starts at the next renewal. */
  pending: ProductPlan | null
  expiresAt: number | null
  /** While a payment is failing, the plan stays on until this time. */
  graceExpiresAt: number | null
  willRenew: boolean
  /** App Store / Google Play subscriptions page, or the web customer portal. */
  managementUrl: string | null
  sandbox: boolean
  /** Removal (letters, forms, opt-outs) is on for the profile this request acts on. */
  removal: boolean
  /** What covers the signed-in person themselves, whichever profile is open: beta, self-hosted, their own plan, or the household owner's. */
  coveredBy: 'beta' | 'self' | 'own' | 'household' | null
  /**
   * Set only while a bigger plan from a code is on: the subscription behind it. It is billed whatever the code gives, so an
   * app must show it and must not say that nothing is charged. Absent from an older API.
   */
  bought?: { plan: PaidPlan; people: number; period: BillingPeriod | null; status: EntitlementStatus; source: BillingSource | null; expiresAt: number | null; willRenew: boolean }
  /** Plans can be bought at all. false: there is no store behind this service yet, and only a code gives a plan. */
  forSale: boolean
  /** Set while the web may not start a purchase (docs/billing.md "Who sold it"). The phones' own stores are not concerned. */
  webClosed?: true
  /** Subscriptions beside the plan above that can still charge the card. A second purchase next to one would be charged too. Absent: none. */
  stillBilled?: StillBilled[]
}

/**
 * An access code, as typed or from a link. Case, spaces and dashes do not matter. Errors: `invalid_code` (400: wrong,
 * used up or expired, all with the same words), `code_already_used` (409: by this person), `plan_already_on` (409),
 * `rate_limited` (429), `code_not_in_app` (403: from the iPhone app, where Apple does not allow one).
 */
export const RedeemCodeInput = z.object({ code: z.string().trim().min(1).max(80) })
export type RedeemCodeInput = z.infer<typeof RedeemCodeInput>

// RevenueCat's wire shapes: only the fields the API reads; everything else passes through untouched.

/** One webhook event (https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields). */
export const RevenueCatEvent = z
  .object({
    id: z.string().min(1),
    type: z.string().min(1),
    app_user_id: z.string().nullish(),
    original_app_user_id: z.string().nullish(),
    aliases: z.array(z.string()).nullish(),
    product_id: z.string().nullish(),
    new_product_id: z.string().nullish(),
    // Stripe, when RevenueCat goes by price: the price bought, and on a PRODUCT_CHANGE the one changed to.
    price_id: z.string().nullish(),
    new_price_id: z.string().nullish(),
    entitlement_ids: z.array(z.string()).nullish(),
    period_type: z.string().nullish(),
    purchased_at_ms: z.number().nullish(),
    expiration_at_ms: z.number().nullish(),
    grace_period_expiration_at_ms: z.number().nullish(),
    event_timestamp_ms: z.number().nullish(),
    environment: z.string().nullish(),
    store: z.string().nullish(),
    cancel_reason: z.string().nullish(),
    expiration_reason: z.string().nullish(),
    transferred_from: z.array(z.string()).nullish(),
    transferred_to: z.array(z.string()).nullish(),
  })
  .passthrough()
export type RevenueCatEvent = z.infer<typeof RevenueCatEvent>

/** The webhook body: `{ api_version, event }`. */
export const RevenueCatWebhook = z.object({ api_version: z.string().optional(), event: RevenueCatEvent }).passthrough()

/** `product_plan_identifier`: Google Play only, the base plan. There the product is `sepia` and the plan `yearly`. */
export const RevenueCatEntitlementInfo = z
  .object({ expires_date: z.string().nullish(), grace_period_expires_date: z.string().nullish(), product_identifier: z.string().nullish(), product_plan_identifier: z.string().nullish(), purchase_date: z.string().nullish() })
  .passthrough()
export type RevenueCatEntitlementInfo = z.infer<typeof RevenueCatEntitlementInfo>

export const RevenueCatSubscription = z
  .object({
    expires_date: z.string().nullish(),
    grace_period_expires_date: z.string().nullish(),
    store: z.string().nullish(),
    is_sandbox: z.boolean().nullish(),
    unsubscribe_detected_at: z.string().nullish(),
    billing_issues_detected_at: z.string().nullish(),
    refunded_at: z.string().nullish(),
    purchase_date: z.string().nullish(),
    period_type: z.string().nullish(),
    product_plan_identifier: z.string().nullish(),
    management_url: z.string().nullish(),
  })
  .passthrough()
export type RevenueCatSubscription = z.infer<typeof RevenueCatSubscription>

/** GET https://api.revenuecat.com/v1/subscribers/{app_user_id} */
export const RevenueCatSubscriber = z
  .object({
    subscriber: z
      .object({
        original_app_user_id: z.string().nullish(),
        management_url: z.string().nullish(),
        entitlements: z.record(z.string(), RevenueCatEntitlementInfo).default({}),
        subscriptions: z.record(z.string(), RevenueCatSubscription).default({}),
      })
      .passthrough(),
  })
  .passthrough()
export type RevenueCatSubscriber = z.infer<typeof RevenueCatSubscriber>

export const BILLING_ROUTES = {
  billing: 'GET /api/billing/me', // -> BillingStatus (the signed-in account; `removal` for the acting profile)
  redeemCode: 'POST /api/billing/code', // RedeemCodeInput -> BillingStatus (the signed-in account's own plan)
  syncBilling: 'POST /api/billing/sync', // -> BillingStatus (re-reads RevenueCat now: after a purchase or restore)
  revenuecatWebhook: 'POST /api/billing/revenuecat', // RevenueCat webhook (Authorization: REVENUECAT_WEBHOOK_AUTH)
} as const

// ───────────────────────────── Marketing email: opt-in product updates ─────────────────────────────
//
// Optional, opt-in only (docs/marketing.md). Consent belongs to a login (the Better Auth user), never to a profile:
// dependents and household members are never marketed to unless they have their own login and opted in themselves.
// Every change is an append-only consent record (proof of consent). Sending is a separate path on its own Postmark
// broadcast stream and domain, never the letters or notify streams.

/** The exact opt-in wording people see. Bump `version` whenever `text` changes; records keep the version they saw. */
export const MARKETING_CONSENT_WORDING = {
  version: '2026-12-21',
  text: 'Send me occasional product updates and tips. Unsubscribe anytime.',
} as const

/** Where a consent change came from. Customers can set only `signup` and `settings`. */
export type MarketingConsentSource = 'signup' | 'settings' | 'import' | 'unsubscribe_link' | 'postmark' | 'operator'

export const MarketingConsentInput = z.object({
  optedIn: z.boolean(),
  source: z.enum(['signup', 'settings']),
  /** The wording version the person saw; the server records the current one when omitted. */
  wordingVersion: z.string().max(40).optional(),
})

export interface MarketingConsent {
  /** false when marketing email does not exist here (self mode). */
  available: boolean
  optedIn: boolean
  source: MarketingConsentSource | null
  at: number | null
  wordingVersion: string | null
  /** Our address bounced or was reported as spam: nothing is sent even while opted in. */
  suppressed: boolean
}

export const MARKETING_ROUTES = {
  marketingConsent: 'GET /api/marketing/consent', // -> MarketingConsent (the signed-in login, never X-Sepia-Profile)
  setMarketingConsent: 'POST /api/marketing/consent', // MarketingConsentInput -> MarketingConsent
  marketingUnsubscribe: 'POST /api/marketing/unsubscribe', // ?token= (no sign-in; GET too: the link in every email)
} as const

// ───────────────────────────── Waitlist: sign-ups closed until launch ─────────────────────────────
//
// WAITLIST_MODE (env): on (default in cloud) = new accounts cannot be created and the site and app collect emails
// instead; off (default in dev and self) = sign-ups open. Both routes are public (no session). POST answers the same
// `{ ok: true }` for a new address, an address already on the list and a filled honeypot, so it never reveals who is
// on the list. Errors: `invalid_input` (400), `forbidden_origin` (403), `payload_too_large` (413), `rate_limited` (429).
// A form post (application/x-www-form-urlencoded, the site without JavaScript) gets a 303 back to the site instead.

export const WaitlistPlan = z.enum(['free', 'sepia', 'family'])
export type WaitlistPlan = z.infer<typeof WaitlistPlan>

export const WaitlistInput = z.object({
  email: z.string().trim().max(254).email(),
  /** The plan they were looking at, from a pricing CTA. */
  plan: WaitlistPlan.optional(),
  /** Where they signed up: `site-hero`, `site-pricing`, `app-register`… */
  source: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
  /** Honeypot: hidden from people, filled by bots. Anything in it: accepted and dropped. */
  website: z.string().max(2000).optional(),
})
export type WaitlistInput = z.infer<typeof WaitlistInput>

export interface WaitlistJoined {
  ok: true
}

export interface WaitlistStatus {
  /** true: sign-ups are open (WAITLIST_MODE=off). false: show the waitlist form. */
  open: boolean
  /** Where plans stand, for pages shown before sign-in: free for everyone in the beta, only by code, or for sale. */
  plans: 'beta' | 'code' | 'sale'
}

export const WAITLIST_ROUTES = {
  waitlistStatus: 'GET /api/waitlist/status', // -> WaitlistStatus (public)
  joinWaitlist: 'POST /api/waitlist', // WaitlistInput -> WaitlistJoined (public; CORS: SITE_ORIGIN and the app)
} as const

// ───────────────────────────── The phone apps ─────────────────────────────

/**
 * What the iPhone and Android apps send with every call: `ios/1.2.0+34` (platform, version, build). The web app never
 * sends it: a browser always gets the current one.
 */
export const APP_HEADER = 'x-sepia-app'

export interface AppStatus {
  /** false: this version is older than the API still answers. The app asks the person to update it. */
  supported: boolean
  /** The app's page in its store, when there is one. */
  storeUrl: string | null
}

export const APP_ROUTES = {
  appStatus: 'GET /api/app/status', // APP_HEADER -> AppStatus (public)
} as const

/** Android: the channel every alert is filed under. The API names it in a push, the app makes it on the phone. */
export const PUSH_CHANNEL = 'default'
/** Android: results (a first deletion, a page gone). Used only for people who turned these on, in an app that made the channel. */
export const PUSH_RESULTS_CHANNEL = 'results'
/** The one sentence a result alert shows. It carries nothing else, so the app knows by it that a tap leads to the progress page. */
export const PUSH_RESULT_TEXT = 'There is a result to see.'

/**
 * Pages a phone opens in the installed app when their web address is tapped (universal links, App Links). The rest stay
 * in the browser: `/auth/callback` finishes a sign-in that began there, and `/email-confirmed` and `/shared` are often
 * opened by somebody without the app. deploy/Caddyfile and apps/app/app.json repeat this list
 * (test/app-links.test.ts).
 */
export const APP_LINK_PATHS = ['/auth/open', '/register', '/invite', '/home', '/request', '/progress', '/update/', '/activity', '/settings', '/task/', '/people-search', '/mailbox', '/message/', '/plan', '/people', '/authorization', '/reports', '/information', '/whats-new', '/help-us', '/search/', '/removal/'] as const
