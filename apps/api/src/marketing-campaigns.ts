// Who gets a marketing email, and sending it: segments, campaigns (the operator CLI), and the one lifecycle email.
// docs/marketing.md.
//
// Every recipient comes from `store.optedInRecipients()`: a login whose newest consent record says yes, not suppressed
// (bounce or complaint on the broadcast stream), with a verified sign-in email, its own profile and not a dependent.
// Deleted accounts have no login row, so they are never there. On top of that, here: the address must not be one of
// our own mail domains or any broker's address, and nobody gets two marketing emails within MIN_GAP_MS. Each send is
// claimed in marketing_sends first (unique per campaign and account), so a campaign reaches nobody twice, even if two
// operators run it at once. Consent and suppression are read again right before each send.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allBrokers } from '@sepia/broker-data'
import type { MarketingRecipient } from '@sepia/db'
import type { MarketingSender } from '@sepia/mail'
import { removalAccess } from './billing.ts'
import { CampaignError, fillVariables, logoImage, parseCampaign, PostalAddressMissing, renderMarketingEmail, type Campaign } from './marketing-email.ts'
import { marketingAvailable, unsubscribeUrl } from './marketing.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Nobody gets two marketing emails (campaigns or lifecycle) within this time. */
export const MIN_GAP_MS = 3 * DAY
/** Sends per second during a campaign (Postmark allows far more; this keeps a mistake small and stoppable). */
export const SENDS_PER_SECOND = 2

export const SEGMENTS = ['free_not_upgraded', 'all_opted_in'] as const
export type Segment = (typeof SEGMENTS)[number]
export const isSegment = (s: string): s is Segment => (SEGMENTS as readonly string[]).includes(s)

const BROKER_ADDRESSES = new Set(allBrokers.flatMap((b) => (b.email ? [b.email.trim().toLowerCase()] : [])))

/** A customer's own sign-in address: never one of our mail domains, never a broker's address. */
export function isSendableAddress(deps: Pick<Deps, 'env'>, email: string): boolean {
  const a = email.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)) return false
  const domain = a.slice(a.lastIndexOf('@') + 1)
  const ours = new Set([deps.env.mailDomain, deps.env.notifyDomain, deps.env.raw.MARKETING_DOMAIN?.trim() || 'news.sepiaprivacy.com'].map((d) => d.toLowerCase()))
  return !ours.has(domain) && !BROKER_ADDRESSES.has(a)
}

/** True when the account has removal through a paid plan (its own, or its household owner's Family). */
async function paid(deps: Deps, userId: string): Promise<boolean> {
  return (await removalAccess({ env: { mode: deps.env.mode, billingMode: 'live' }, store: deps.store }, userId)).removal
}

/**
 * The accounts a segment holds right now.
 * - all_opted_in: everyone who opted in and can be reached.
 * - free_not_upgraded: of those, accounts without a paid plan. While BILLING_MODE=beta every account counts as paid, so
 *   it is empty, unless MARKETING_BETA_FREE_SEGMENT=1 (testing) counts accounts without a bought plan as free.
 */
export async function selectSegment(deps: Deps, segment: Segment): Promise<MarketingRecipient[]> {
  if (!marketingAvailable(deps)) return []
  const all = (await deps.store.optedInRecipients()).filter((r) => isSendableAddress(deps, r.email))
  if (segment === 'all_opted_in') return all
  if (deps.env.billingMode === 'beta' && !deps.env.marketing.betaFreeSegment) return []
  const out: MarketingRecipient[] = []
  for (const r of all) if (!(await paid(deps, r.userId))) out.push(r)
  return out
}

// ───────────────────────────── sending ─────────────────────────────

export interface Prepared {
  campaign: Campaign
  kind: 'campaign' | 'lifecycle'
}

export function loadCampaign(path: string): Campaign {
  return parseCampaign(readFileSync(path, 'utf8'), path)
}

/** Variables every campaign may use. */
export function baseVariables(deps: Pick<Deps, 'env'>): Record<string, string> {
  return { app_url: deps.env.appUrl, pricing_url: `${deps.env.appUrl}/pricing`, audit_url: `${deps.env.appUrl}/people-search`, settings_url: `${deps.env.appUrl}/settings` }
}

/** The rendered email for one account (or for a preview, with a placeholder unsubscribe token). */
export function renderFor(deps: Pick<Deps, 'env'>, c: Campaign, opts: { userId: string; provider: 'postmark' | 'mailpit' | 'preview'; vars?: Record<string, string | number> }) {
  const vars = { ...baseVariables(deps), ...(opts.vars ?? {}) }
  const subject = fillVariables(c.subject, vars)
  const preheader = fillVariables(c.preheader, vars)
  const url = unsubscribeUrl(deps, opts.userId, c.id)
  const { html, text } = renderMarketingEmail({
    subject,
    preheader,
    markdown: fillVariables(c.body, vars),
    postalAddress: deps.env.marketing.postalAddress,
    unsubscribeUrl: url,
    provider: opts.provider,
    settingsUrl: `${deps.env.appUrl}/settings`,
  })
  return { subject, html, text, unsubscribeUrl: url }
}

function requireSender(deps: Deps): MarketingSender {
  if (!deps.marketingMail) throw new CampaignError('marketing email is not configured: it needs MAIL_OUTBOUND_DRIVER=postmark (or Mailpit in dev), see docs/marketing.md')
  return deps.marketingMail
}

export type OneOutcome = 'sent' | 'failed' | 'already_sent' | 'not_opted_in' | 'too_soon'

/**
 * Send one campaign to one account, once. Re-reads consent and suppression, applies the gap, claims the send row,
 * renders with the account's own unsubscribe token, and records Postmark's MessageID or the error.
 */
export async function sendOne(deps: Deps, p: Prepared, r: MarketingRecipient, opts: { now?: number; vars?: Record<string, string | number> } = {}): Promise<OneOutcome> {
  const sender = requireSender(deps)
  if (!deps.env.marketing.postalAddress) throw new PostalAddressMissing()
  const now = opts.now ?? Date.now()
  const [consent, suppression] = await Promise.all([deps.store.currentConsent(r.userId), deps.store.getSuppression(r.userId)])
  if (!consent?.optedIn || suppression) return 'not_opted_in'
  const last = await deps.store.lastSendAt(r.userId)
  if (last !== null && last > now - MIN_GAP_MS) return 'too_soon'
  if (!(await deps.store.claimSend(p.campaign.id, r.userId))) return 'already_sent'
  try {
    const mail = renderFor(deps, p.campaign, { userId: r.userId, provider: sender.config.provider, ...(opts.vars ? { vars: opts.vars } : {}) })
    const { messageId } = await sender.send({
      to: r.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      listUnsubscribeUrl: mail.unsubscribeUrl,
      tag: p.campaign.id,
      metadata: { sepia_campaign: p.campaign.id.slice(0, 80), sepia_kind: p.kind },
      inline: [logoImage()],
    })
    await deps.store.finishSend(p.campaign.id, r.userId, { status: 'sent', messageId })
    return 'sent'
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await deps.store.finishSend(p.campaign.id, r.userId, { status: 'failed', error: message })
    // Postmark refuses an inactive (bounced, complained or unsubscribed) address: stop trying it.
    if ((err as { code?: string }).code === 'recipient_inactive') await deps.store.setSuppression(r.userId, 'manual')
    deps.log.warn('marketing send failed', { userId: r.userId, campaign: p.campaign.id, err: message })
    return 'failed'
  }
}

export interface CampaignReport {
  campaign: string
  segment: Segment
  /** In the segment now. */
  inSegment: number
  alreadySent: number
  tooSoon: number
  /** Would be sent (dry run) or were tried. */
  toSend: number
  sent: number
  failed: number
  skipped: number
  dryRun: boolean
  postalAddressMissing: boolean
}

/** `marketing send`: dry run unless `confirm`. Records the campaign on the first real send. */
export async function sendCampaign(
  deps: Deps,
  campaign: Campaign,
  opts: { segment: Segment; confirm: boolean; now?: number; perSecond?: number; sleep?: (ms: number) => Promise<void>; onProgress?: (n: number, total: number) => void },
): Promise<CampaignReport> {
  const now = opts.now ?? Date.now()
  const members = await selectSegment(deps, opts.segment)
  const sentTo = await deps.store.campaignRecipients(campaign.id)
  const report: CampaignReport = { campaign: campaign.id, segment: opts.segment, inSegment: members.length, alreadySent: 0, tooSoon: 0, toSend: 0, sent: 0, failed: 0, skipped: 0, dryRun: !opts.confirm, postalAddressMissing: !deps.env.marketing.postalAddress }
  const todo: MarketingRecipient[] = []
  for (const r of members) {
    if (sentTo.has(r.userId)) report.alreadySent++
    else {
      const last = await deps.store.lastSendAt(r.userId)
      if (last !== null && last > now - MIN_GAP_MS) report.tooSoon++
      else todo.push(r)
    }
  }
  report.toSend = todo.length
  // Rendering once up front catches a bad variable or link before anyone is sent anything.
  renderFor(deps, campaign, { userId: 'preview', provider: 'preview' })
  if (!opts.confirm) return report
  if (!deps.env.marketing.postalAddress) throw new PostalAddressMissing()
  requireSender(deps)

  const existing = await deps.store.getCampaign(campaign.id)
  if (existing && existing.contentHash !== campaign.hash) {
    deps.log.warn('campaign file changed since it was first sent', { campaign: campaign.id })
  }
  await deps.store.ensureCampaign({ id: campaign.id, kind: 'campaign', subject: campaign.subject, segment: opts.segment, contentHash: campaign.hash })
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)))
  const gap = 1000 / Math.max(1, opts.perSecond ?? SENDS_PER_SECOND)
  for (const [i, r] of todo.entries()) {
    const out = await sendOne(deps, { campaign, kind: 'campaign' }, r, { now })
    if (out === 'sent') report.sent++
    else if (out === 'failed') report.failed++
    else report.skipped++
    opts.onProgress?.(i + 1, todo.length)
    if (i < todo.length - 1) await sleep(gap)
  }
  deps.log.info('marketing campaign sent', { campaign: campaign.id, segment: opts.segment, sent: report.sent, failed: report.failed, skipped: report.skipped })
  return report
}

/**
 * `marketing test`: one copy to one confirmed address: the verified sign-in email of an existing account. Not
 * recorded as a campaign send (the subject says [Test]); the postal address rule still applies.
 */
export async function sendTest(deps: Deps, campaign: Campaign, to: string): Promise<{ messageId: string; userId: string }> {
  const sender = requireSender(deps)
  if (!deps.env.marketing.postalAddress) throw new PostalAddressMissing()
  const email = to.trim().toLowerCase()
  const userId = await deps.store.userIdByEmail(email)
  const user = userId ? await deps.store.getUser(userId) : null
  const verified = userId ? await deps.store.isEmailVerified(userId) : false
  if (!userId || !user || !verified) throw new CampaignError(`${to} is not the confirmed sign-in email of a Sepia account; test sends go only to one of those`)
  if (!isSendableAddress(deps, email)) throw new CampaignError(`${to} is one of our own or a broker's addresses`)
  const mail = renderFor(deps, campaign, { userId, provider: sender.config.provider })
  const { messageId } = await sender.send({
    to: email,
    subject: `[Test] ${mail.subject}`,
    html: mail.html,
    text: mail.text,
    listUnsubscribeUrl: mail.unsubscribeUrl,
    tag: `test-${campaign.id}`.slice(0, 80),
    metadata: { sepia_campaign: campaign.id.slice(0, 80), sepia_kind: 'test' },
    inline: [logoImage()],
  })
  return { messageId, userId }
}

// ───────────────────────────── the lifecycle email ─────────────────────────────
//
// "Your audit found N listings": once, to opted-in free accounts, a day after their first people-search audit
// finished with at least one listing. Audits that finished more than LIFECYCLE_WINDOW_MS ago are left alone, so
// switching MARKETING_AUTOMATIONS on later does not email everyone at once about an old audit.

export const LIFECYCLE_AUDIT_ID = 'lifecycle-audit-listings'
export const LIFECYCLE_DELAY_MS = DAY
export const LIFECYCLE_WINDOW_MS = 14 * DAY

let lifecycleCampaign: Campaign | null = null
export function auditLifecycleCampaign(): Campaign {
  lifecycleCampaign ??= parseCampaign(readFileSync(join(import.meta.dirname, '../marketing/lifecycle/audit-found-listings.md'), 'utf8'), 'audit-found-listings.md')
  return { ...lifecycleCampaign, id: LIFECYCLE_AUDIT_ID }
}

export interface LifecycleReport {
  due: number
  sent: number
  failed: number
  skipped: number
}

/** The hourly job (MARKETING_AUTOMATIONS=on). Safe to run any number of times: each account is claimed once. */
export async function runAuditLifecycle(deps: Deps, now = Date.now()): Promise<LifecycleReport> {
  const report: LifecycleReport = { due: 0, sent: 0, failed: 0, skipped: 0 }
  if (!deps.env.marketing.automations || !marketingAvailable(deps) || !deps.marketingMail || !deps.env.marketing.postalAddress) return report
  const audits = (await deps.store.firstAuditsFinishedBetween(now - LIFECYCLE_WINDOW_MS, now - LIFECYCLE_DELAY_MS)).filter((a) => a.listings > 0)
  if (!audits.length) return report
  const free = new Map((await selectSegment(deps, 'free_not_upgraded')).map((r) => [r.userId, r]))
  const sentTo = await deps.store.campaignRecipients(LIFECYCLE_AUDIT_ID)
  const due = audits.filter((a) => free.has(a.userId) && !sentTo.has(a.userId))
  report.due = due.length
  if (!due.length) return report
  const campaign = auditLifecycleCampaign()
  await deps.store.ensureCampaign({ id: campaign.id, kind: 'lifecycle', subject: campaign.subject, segment: 'free_not_upgraded', contentHash: campaign.hash })
  for (const a of due) {
    const vars = { listings: a.listings, listings_word: a.listings === 1 ? 'listing' : 'listings', them: a.listings === 1 ? 'it' : 'them' }
    const out = await sendOne(deps, { campaign, kind: 'lifecycle' }, free.get(a.userId)!, { now, vars })
    if (out === 'sent') report.sent++
    else if (out === 'failed') report.failed++
    else report.skipped++
  }
  deps.log.info('marketing lifecycle', { campaign: campaign.id, ...report })
  return report
}
