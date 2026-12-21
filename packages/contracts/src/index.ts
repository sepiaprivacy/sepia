// The contracts every part of Sepia builds against: API shapes (shared by the server, the Expo app and the web
// app), the mail driver, the browser service, the agent runner and the store. Change these only on purpose: several
// packages depend on them.

import { z } from 'zod'
import type { Channel, JurisdictionId, Profile, ReplyKind, Request, RequestState } from '@sepia/core'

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
export const AuthorizeInput = z.object({ signedName: z.string().min(2).max(120), agree: z.literal(true) })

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
  } | null
}

// ───────────────────────────── API: dashboard ─────────────────────────────

/** Where a request sits on the dashboard. */
export type Group = 'removed' | 'waiting' | 'queued' | 'needs_you' | 'stuck' | 'off'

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
}

export interface Totals {
  brokersKnown: number
  contacted: number
  removed: number
  waiting: number
  queued: number
  needsYou: number
  stuck: number
  overdue: number
  confirmedDeleted: number
  noRecord: number
  optedOut: number
}

export interface Task {
  id: string
  ref: string | null
  kind: 'approve_first_letters' | 'unclear_reply' | 'form_blocked' | 'complaint' | 'question' | 'verify_email'
  title: string
  body: string
  /** Choices the person can answer with; empty means acknowledge only. */
  options: string[]
  status: 'open' | 'done' | 'dismissed'
  createdAt: number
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
  request: RequestRow & { law: string; escalation: number }
  timeline: ActivityItem[]
  messages: { id: string; direction: 'out' | 'in'; at: number; from: string; to: string; subject: string; text: string; classifiedAs: ReplyKind | null }[]
  formRuns: { id: string; at: number; outcome: FormOutcome; screenshotUrl: string | null; notes: string }[]
}

export const ResolveTaskInput = z.object({ answer: z.string().max(2000).optional() })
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
  pushToken: 'POST /api/push-token', // PushTokenInput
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

export const FormOutcome = z.enum(['submitted', 'blocked', 'needs_id', 'captcha_failed', 'not_found', 'failed'])
export type FormOutcome = z.infer<typeof FormOutcome>

/** POST http://browser:8790/fill */
export const FillRequest = z.object({
  url: z.string().url(),
  /** The only values the browser agent may type. Keys are descriptive; the agent maps them to fields. */
  values: z.record(z.union([z.string(), z.array(z.string())])),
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

export interface BrowserClient {
  fill(req: FillRequest): Promise<FillResult>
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
}

export interface Household {
  id: string
  name: string
  plan: 'free' | 'sepia' | 'family'
  seats: number
  members: HouseholdMember[]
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
