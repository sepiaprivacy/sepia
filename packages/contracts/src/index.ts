// The contracts every part of Broker Hub builds against: API shapes (shared by the server, the Expo app and the web
// app), the mail driver, the browser service, the agent runner and the store. Change these only on purpose: several
// packages depend on them.

import { z } from 'zod'
import type { Channel, JurisdictionId, Profile, ReplyKind, Request, RequestState } from '@brokerhub/core'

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

/** Everything the agent may read or change, implemented by @brokerhub/db for real and in memory for tests. */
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
