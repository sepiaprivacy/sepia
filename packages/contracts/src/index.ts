// The contracts every part of Sepia builds against: API shapes (shared by the server, the Expo app and the web
// app), the mail driver, the browser service, the agent runner and the store. Change these only on purpose: several
// packages depend on them.

import { z } from 'zod'
import { validBirthDate, type Channel, type JurisdictionId, type Profile, type ReplyKind, type Request, type RequestState } from '@sepia/core'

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
  phone: z.string().max(40).optional(),
})
export type ProfileInput = z.infer<typeof ProfileInput>

export const AddEmailInput = z.object({ address: z.string().email() })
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
}

export interface Me {
  mode: Mode
  user: { id: string; email: string; name: string | null } | null
  customer: {
    legalName: string | null
    jurisdiction: JurisdictionId | null
    city: string | null
    region: string | null
    country: string | null
    knownEmails: KnownEmail[]
    mailbox: string | null
    status: 'onboarding' | 'active' | 'paused'
    onboardingStep: OnboardingStep
    firstLettersApprovedAt: number | null
    authorizedAt: number | null
    /** Set while the authorization is withdrawn: nothing is sent or submitted until a new one is signed. */
    authorizationRevokedAt: number | null
  } | null
  /** The signed-in login's own choice (never a dependent's): email about things that need them and progress. */
  notifications?: { email: boolean }
}

// ───────────────────────────── API: dashboard ─────────────────────────────

/** Where a request sits on the dashboard. */
/**
 * `working`: Sepia's own next step (a web form to fill, a confirmation link to open). `needs_you`: an open card asks
 * the person about it. `stuck`: the broker cannot be reached, or refused or ignored every letter.
 */
export type Group = 'removed' | 'waiting' | 'queued' | 'working' | 'needs_you' | 'stuck' | 'off'

/**
 * A finer reading of where a request sits, for honest counts: `deleted` (confirmed), `no_record` (they say they hold
 * nothing: not a removal), `opted_out`, `waiting`, `with_sepia` (our own next step), `needs_you` (an open card),
 * `unreachable`, `escalated`, `queued`, `off`.
 */
export type RequestStanding = 'deleted' | 'no_record' | 'opted_out' | 'waiting' | 'with_sepia' | 'needs_you' | 'unreachable' | 'escalated' | 'queued' | 'off'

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
  /** Closed in the person's favour: confirmedDeleted + noRecord + optedOut. "No data held" is not a deletion. */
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
  agent: { lastRunAt: number | null; nextRunAt: number | null; status: 'idle' | 'working' | 'paused' }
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
  timeline: ActivityItem[]
  messages: { id: string; direction: 'out' | 'in'; at: number; from: string; to: string; subject: string; text: string; classifiedAs: ReplyKind | null }[]
  formRuns: { id: string; at: number; outcome: FormOutcome; screenshotUrl: string | null; notes: string }[]
}

export const ResolveTaskInput = z.object({ answer: z.string().max(2000).optional() })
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
  approveFirstLetters: 'POST /api/onboarding/approve', // -> Me (starts the agent)
  dashboard: 'GET /api/dashboard', // -> Dashboard
  request: 'GET /api/requests/:ref', // -> RequestDetail
  resolveTask: 'POST /api/tasks/:id/resolve', // ResolveTaskInput -> Task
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

export const FormOutcome = z.enum(['submitted', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed'])
export type FormOutcome = z.infer<typeof FormOutcome>

/** POST http://browser:8790/fill */
export const FillRequest = z.object({
  url: z.string().url(),
  /** The only values the browser agent may type. Keys are descriptive; the agent maps them to fields. */
  values: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
  /** Plain-language goal, e.g. "Submit a deletion and do-not-sell request". */
  goal: z.string(),
  model: z.string().optional(),
  timeoutSeconds: z.number().int().min(30).max(900).default(300),
})
export type FillRequest = z.infer<typeof FillRequest>

export const FillResult = z.object({
  outcome: FormOutcome,
  finalUrl: z.string().nullable(),
  /** PNG, base64, of the last page (the confirmation when submitted). */
  screenshot: z.string().nullable(),
  notes: z.string(),
  steps: z.number().int(),
  model: z.string(),
  seconds: z.number(),
})
export type FillResult = z.infer<typeof FillResult>

/** What a people-search site's search form may be given. Only these values are ever typed. */
export const SearchInputs = z.object({
  fullName: z.string().min(2).max(120),
  firstName: z.string().max(60).optional(),
  lastName: z.string().max(60).optional(),
  city: z.string().max(80).optional(),
  state: z.string().max(40).optional(),
  age: z.string().max(10).optional(),
  phone: z.string().max(40).optional(),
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
  pages: z.array(z.object({ url: z.string().url(), text: z.string(), screenshot: z.string().nullable() })).optional(),
})
export type SearchResult = z.infer<typeof SearchResult>

export interface BrowserClient {
  fill(req: FillRequest): Promise<FillResult>
  /** People-search scan of one site. Optional so older clients and stubs still satisfy the contract. */
  search?(req: SearchRequest): Promise<SearchResult>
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
  /** Inbound mail not yet handled by the agent, already passed through the authenticity check (`ref` set) or not (`ref` null). */
  unhandledInbound(userId: string): Promise<{ id: string; ref: string | null; mail: InboundMail; authentic: boolean; reason?: string }[]>
  markHandled(userId: string, messageId: string): Promise<void>
  /** Message-IDs of letters we sent, mapped to their request ref (for thread matching). */
  sentMessageIds(userId: string): Promise<Map<string, string>>
  addFormRun(userId: string, ref: string, result: FillResult): Promise<string>
  addTask(userId: string, t: Omit<Task, 'id' | 'status' | 'createdAt'>): Promise<string>
  addEvent(userId: string, e: Omit<ActivityItem, 'id' | 'at'> & { data?: unknown }): Promise<void>
  /** Schedule a future agent wake-up (deadline timers, follow-ups). */
  scheduleWake(userId: string, at: number, trigger: AgentTrigger): Promise<void>
}

export interface AgentRunner {
  runTurn(userId: string, trigger: AgentTrigger): Promise<AgentTurnResult>
}

// ───────────────────────────── Accounts, households and profiles ─────────────────────────────
//
// Registration comes first: in cloud/dev every customer route needs a signed-in user. A *profile* is one person
// whose data we remove (legal name, emails, mailbox, requests). A *user* is a login. Every user owns one profile (their
// own). A *household* groups profiles under one plan (Sepia Family: up to 4).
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
}

export interface Household {
  id: string
  name: string
  plan: 'free' | 'sepia' | 'family'
  seats: number
  members: HouseholdMember[]
  /**
   * Dependents removed from the household whose data is still held (owner and admins only). Each can be restored or
   * deleted for good; one left alone is deleted automatically at `deleteAt`.
   */
  removed?: { profileId: string; name: string | null; removedAt: number; deleteAt: number }[]
}

export const CreateHouseholdInput = z.object({ name: z.string().min(1).max(80) })
export const InviteInput = z.object({ email: z.string().email(), role: z.enum(['admin', 'member']).default('member') })
export const AcceptInviteInput = z.object({ token: z.string().min(16) })
export const DependentInput = z.object({
  legalName: z.string().min(2).max(120),
  relationship: z.enum(['child', 'managed_adult']),
  /** The guardian/manager confirms they have the right to act for this person. */
  attest: z.literal(true),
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

export const NotificationsInput = z.object({ email: z.boolean() })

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
  /** Set once the person asked for everything to stop through this link. */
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
  sharedStop: 'POST /api/shared/stop', // ShareTokenInput -> SharedView (pauses everything done in their name)
} as const

// ───────────────────────────── People-search: audit scan and opt-outs ─────────────────────────────
//
// The free audit searches the top people-search sites for the profile, keeps a screenshot of every listing found,
// and (with the customer's approval of each listing) submits the site's own opt-out form. All routes act on the
// request's profile (X-Sepia-Profile, as everywhere).
//
// PEOPLE_SEARCH_MODE (env; the operator can override it per profile with a script, customers cannot):
//   auto     the product: search, match, submit, click the confirmation link, keep evidence, re-scan monthly and
//            re-submit, all unattended. Sure matches are removed without asking; a possible match is checked again on
//            its own listing page first, and only a still-ambiguous one asks "Is this you?". A person is asked only for
//            a step Sepia cannot do yet (a phone call/SMS, an account: `needs`), or after retries are used up. An ID
//            demand is never a hand-off: it is refused in writing and escalated like a letter's.
//   approve  testing: submit only listings the customer confirmed
//   dry_run  testing: search and screenshot; never submit anything (the configured default for now)

export const PeopleSearchMode = z.enum(['dry_run', 'approve', 'auto'])
export type PeopleSearchMode = z.infer<typeof PeopleSearchMode>

export type MatchVerdict = 'match' | 'possible' | 'no'

export const LISTING_STATUSES = ['found', 'confirmed', 'rejected', 'submitted', 'awaiting_email', 'opted_out', 'removed', 'reappeared', 'manual', 'failed', 'id_refused'] as const
/**
 * found: matched, waiting for a decision ("Is this you?"). confirmed: approved (by the customer, or auto for a sure
 * match); opt-out due. rejected: not them. submitted: opt-out submitted, nothing more expected. awaiting_email:
 * submitted, the site's confirmation email is expected. opted_out: confirmed by link. removed: a re-scan no longer finds
 * it. reappeared: found again after an opt-out (re-submitted, already approved). manual: blocked on a step Sepia cannot
 * do yet, named in `needs` (phone, account), or waiting for a detail the site's opt-out requires and the person has not
 * given (birthYear, birthDate); the listing keeps its approval and data so it resumes once that is solved. failed: retries used up; handed to the customer. id_refused: the site demanded an ID document; refused
 * in writing and escalated through the letters where a law applies, otherwise recorded.
 */
export type ListingStatus = (typeof LISTING_STATUSES)[number]

/**
 * A step Sepia cannot do yet. These are resumable blockers, not dead ends: the listing keeps its approval, URL and
 * opt-out evidence, and a future driver (agentic phone/SMS on a per-customer number; managed site accounts in an
 * encrypted vault) picks up listings in `manual` with these `needs` and resumes the opt-out without searching again.
 * `birthYear` / `birthDate`: the site's opt-out requires it (catalog `formRequires`) and the person has not added it;
 * saving it resumes the opt-out at once.
 */
export type ListingNeeds = 'phone' | 'account' | 'birthYear' | 'birthDate'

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
  /** Latest opt-out attempt. */
  optOut: { at: number; outcome: FormOutcome; notes: string; screenshotUrl: string | null; dryRun: boolean } | null
}

export interface PeopleSearchSiteRow {
  siteId: string
  name: string
  domain: string
  /** found: a likely match; possible: someone who may be you; not_found: searched, nothing of yours; error: the search failed; skipped: cannot be searched without an account; pending: not searched yet. */
  status: 'found' | 'possible' | 'not_found' | 'error' | 'skipped' | 'pending'
  note: string
  searchedAt: number | null
  resultsScreenshotUrl: string | null
  /** The site's opt-out needs something we cannot automate (account, phone call). */
  manualOptOut: boolean
  optOutUrl: string | null
  listings: PeopleSearchListing[]
}

export interface PeopleSearchReport {
  mode: PeopleSearchMode
  scan: { id: string; status: 'running' | 'done' | 'failed'; trigger: ScanTrigger; startedAt: number; finishedAt: number | null; sitesSearched: number; sitesTotal: number } | null
  /** When the next scheduled scan is due (first scan, then monthly). */
  nextScanAt: number | null
  totals: { sites: number; found: number; possible: number; notFound: number; optedOut: number }
  sites: PeopleSearchSiteRow[]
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
})
export type SearchHintsInput = z.infer<typeof SearchHintsInput>

export const ConfirmListingInput = z.object({ isMe: z.boolean() })

/** Answers on a confirm_listing task, and the one answer on a hand-off task. */
export const LISTING_ANSWERS = { yes: "Yes, that's me", no: 'Not me', done: 'I did it' } as const

export const PEOPLE_SEARCH_ROUTES = {
  peopleSearch: 'GET /api/people-search', // -> PeopleSearchReport
  startScan: 'POST /api/people-search/scan', // -> PeopleSearchReport (queues a scan; 409 scan_running)
  confirmListing: 'POST /api/people-search/listings/:id/confirm', // ConfirmListingInput -> PeopleSearchReport
  listingScreenshot: 'GET /api/people-search/listings/:id/screenshot', // -> image/png
  resultsScreenshot: 'GET /api/people-search/sites/:siteId/screenshot', // -> image/png (latest results page)
  optOutScreenshot: 'GET /api/people-search/listings/:id/opt-out/screenshot', // -> image/png (latest opt-out attempt)
  hints: 'GET /api/people-search/hints', // -> SearchHintsInput (what was saved)
  saveHints: 'POST /api/people-search/hints', // SearchHintsInput -> { ok: true } (merged: omitted fields keep their value)
} as const

// ───────────────────────────── Billing: plans and the one entitlement per account ─────────────────────────────
//
// RevenueCat is the single source of entitlements on iOS, Android and the web (docs/billing.md). The App User ID is the
// Better Auth user id, so a purchase on one platform unlocks the others. The API caches the state (webhook + REST
// reconcile) and enforces it: without a paid plan an account gets the audit (people-search scan and report) but no
// removal (letters, forms, opt-outs). BILLING_MODE=beta (the default) treats every account as paid.

/** RevenueCat entitlement identifiers. Family products grant both, so anything that checks `sepia` passes for Family. */
export const ENTITLEMENTS = { sepia: 'sepia', family: 'family' } as const

/** Store product ids. Google Play shows them as `<subscription>:<base plan>`, e.g. `sepia:yearly` (docs/billing.md). */
export const PRODUCTS = {
  sepia: { yearly: 'sepia_yearly', monthly: 'sepia_monthly' },
  family: { yearly: 'family_yearly', monthly: 'family_monthly' },
} as const

export type BillingMode = 'beta' | 'live'
export type PaidPlan = 'sepia' | 'family'
export type BillingPeriod = 'monthly' | 'yearly'

/**
 * The plan and period of a store product (or RevenueCat package) id. Accepts the ids in docs/billing.md on every
 * store: `sepia_yearly` (App Store, Web Billing), `sepia:yearly` (Google Play subscription + base plan), and close
 * variants (`family-monthly`, `sepia_annual`, `com.sepiaprivacy.family.yearly`).
 */
export function productPlan(productId: string | null | undefined): { plan: PaidPlan; period: BillingPeriod | null } | null {
  if (!productId) return null
  const id = productId.toLowerCase()
  const plan: PaidPlan | null = /family/.test(id) ? 'family' : /sepia|privacy/.test(id) ? 'sepia' : null
  if (!plan) return null
  const period: BillingPeriod | null = /year|annual|p1y|12m/.test(id) ? 'yearly' : /month|p1m/.test(id) ? 'monthly' : null
  return { plan, period }
}
/**
 * active: renews. cancelled: will not renew, in effect until it expires. billing_issue: a payment failed; in effect
 * during the store's grace period. paused: (Google Play) paused from the next renewal. expired, refunded: ended.
 */
export type EntitlementStatus = 'none' | 'active' | 'cancelled' | 'billing_issue' | 'paused' | 'expired' | 'refunded'
export type BillingSource = 'app_store' | 'play_store' | 'web' | 'promotional' | 'other'

export interface BillingStatus {
  mode: BillingMode
  /** The account's own plan in effect now ('free' when none, or when it ended). */
  plan: 'free' | PaidPlan
  period: BillingPeriod | null
  status: EntitlementStatus
  /** Where it was bought: manage or cancel it there (managementUrl). */
  source: BillingSource | null
  productId: string | null
  /** A downgrade or period change that starts at the next renewal. */
  pending: { plan: PaidPlan; period: BillingPeriod | null } | null
  expiresAt: number | null
  /** While a payment is failing, the plan stays on until this time. */
  graceExpiresAt: number | null
  willRenew: boolean
  /** App Store / Google Play subscriptions page, or the web customer portal. */
  managementUrl: string | null
  sandbox: boolean
  /** Removal (letters, forms, opt-outs) is on for the profile this request acts on. */
  removal: boolean
  /** Why removal is on: beta, self-hosted, the account's own plan, or the household owner's Family plan. */
  coveredBy: 'beta' | 'self' | 'own' | 'household' | null
}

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

export const RevenueCatEntitlementInfo = z
  .object({ expires_date: z.string().nullish(), grace_period_expires_date: z.string().nullish(), product_identifier: z.string().nullish(), purchase_date: z.string().nullish() })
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
    period_type: z.string().nullish(),
  })
  .passthrough()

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
}

export const WAITLIST_ROUTES = {
  waitlistStatus: 'GET /api/waitlist/status', // -> WaitlistStatus (public)
  joinWaitlist: 'POST /api/waitlist', // WaitlistInput -> WaitlistJoined (public; CORS: SITE_ORIGIN and the app)
} as const
