// Opt-in product email (docs/marketing.md): consent history, who a segment holds, the postal-address rule, the
// one-click token, Postmark's SubscriptionChange and bounce webhooks, no double sends, and the lifecycle email.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import { MARKETING_CONSENT_WORDING, PROFILE_HEADER, type Household, type MarketingConsent, type Me } from '@sepia/contracts'
import { authSchema, schema } from '@sepia/db'
import type { MarketingMail, MarketingSender } from '@sepia/mail'
import { eq } from 'drizzle-orm'
import { exportEntries } from '../src/account.ts'
import { auditLifecycleCampaign, LIFECYCLE_AUDIT_ID, runAuditLifecycle, selectSegment, sendCampaign, sendTest } from '../src/marketing-campaigns.ts'
import { parseCampaign, PostalAddressMissing } from '../src/marketing-email.ts'
import { unsubscribeToken, verifyUnsubscribeToken } from '../src/marketing.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const SECRET = 'postmark-webhook-secret-0123456789'
const BASIC = `Basic ${Buffer.from(`postmark:${SECRET}`).toString('base64')}`
const POSTAL = 'Sepia Privacy, 123 Example St, Suite 100, Oakland, CA 94612'
const DAY = 86_400_000

class StubMarketing implements MarketingSender {
  readonly config = { from: 'Sepia Privacy <updates@news.sepiaprivacy.com>', domain: 'news.sepiaprivacy.com', stream: 'product-updates', provider: 'postmark' as const, redirectTo: undefined }
  sent: MarketingMail[] = []
  suppressed: string[] = []
  unsuppressed: string[] = []
  async send(mail: MarketingMail) {
    // A little latency, so concurrent runs really overlap.
    await new Promise((r) => setTimeout(r, 5))
    this.sent.push(mail)
    return { messageId: `pm-${this.sent.length}` }
  }
  async suppress(email: string) {
    this.suppressed.push(email)
  }
  async unsuppress(email: string) {
    this.unsuppressed.push(email)
  }
  to(email: string) {
    return this.sent.filter((m) => m.to === email)
  }
}

const CAMPAIGN = parseCampaign(`---\nsubject: What happens after your free audit\npreheader: Short and calm.\n---\nHello.\n\n[Remove my listings]({{pricing_url}}){.button}\n`, '2026-12-test.md')

async function signUp(h: Harness, email: string) {
  const token = await h.signIn(email)
  h.setToken(null)
  const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
  return { token, id, email }
}
type Who = Awaited<ReturnType<typeof signUp>>

describe.skipIf(!DATABASE_URL)('marketing email', () => {
  let h: Harness
  const pm = new StubMarketing()
  let ann: Who // opted in at sign-up
  let ben: Who // never opted in
  let cat: Who // opted in, then suppressed by a bounce
  let dan: Who // opted in, then deleted the account
  let eve: Who // opted in, then out through the link
  let maya = '' // ann's dependent

  const consent = (who: Who, headers: Record<string, string> = {}) => h.callAs<MarketingConsent>(who.token, 'GET', '/api/marketing/consent', undefined, headers)
  const setConsent = (who: Who, optedIn: boolean, source: 'signup' | 'settings' = 'settings', headers: Record<string, string> = {}) =>
    h.callAs<MarketingConsent>(who.token, 'POST', '/api/marketing/consent', { optedIn, source, wordingVersion: MARKETING_CONSENT_WORDING.version }, { 'user-agent': 'TestBrowser/1.0', 'x-forwarded-for': '203.0.113.7', ...headers })
  const webhook = (body: unknown) => h.callAs<{ ok: boolean; outcomes: string[] }>(null, 'POST', '/api/mail/postmark', body, { authorization: BASIC })
  const ids = async (segment: 'all_opted_in' | 'free_not_upgraded') => (await selectSegment(h.deps, segment)).map((r) => r.userId).sort()

  beforeAll(async () => {
    h = await setup('dev', {
      marketingMail: pm,
      env: { MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_SERVER_TOKEN: 'test-token', POSTMARK_WEBHOOK_SECRET: SECRET, COMPANY_POSTAL_ADDRESS: POSTAL },
    })
    ann = await signUp(h, 'ann@example.com')
    ben = await signUp(h, 'ben@example.com')
    cat = await signUp(h, 'cat@example.com')
    dan = await signUp(h, 'dan@example.com')
    eve = await signUp(h, 'eve@example.com')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('is off by default, and keeps every change as an append-only record with its proof', async () => {
    expect((await consent(ann)).json).toMatchObject({ available: true, optedIn: false, source: null, suppressed: false })
    expect((await setConsent(ann, true, 'signup')).json).toMatchObject({ optedIn: true, source: 'signup', wordingVersion: MARKETING_CONSENT_WORDING.version })
    // The sign-up box counts only as the first record: it never overrides a choice.
    expect((await setConsent(ann, false, 'signup')).json.optedIn).toBe(true)
    await setConsent(ann, false)
    await setConsent(ann, false) // same state: not recorded twice
    await setConsent(ann, true)
    const history = await h.deps.store.consentHistory(ann.id)
    expect(history.map((r) => [r.optedIn, r.source])).toEqual([
      [true, 'signup'],
      [false, 'settings'],
      [true, 'settings'],
    ])
    expect(history[0]).toMatchObject({ wordingVersion: MARKETING_CONSENT_WORDING.version, wording: MARKETING_CONSENT_WORDING.text, ip: '203.0.113.7', userAgent: 'TestBrowser/1.0' })
    expect(history[1]).toMatchObject({ wordingVersion: null, wording: null })
    // Stored encrypted, and the table refuses changes.
    const [raw] = await h.deps.db.select().from(schema.marketingConsents).where(eq(schema.marketingConsents.id, history[0]!.id))
    expect(raw!.ip).not.toContain('203.0.113.7')
    await expect(h.deps.db.update(schema.marketingConsents).set({ optedIn: false }).where(eq(schema.marketingConsents.userId, ann.id))).rejects.toThrow()
    // Changing a choice back pushes it to Postmark's suppression list (the first record does not).
    expect(pm.suppressed).toEqual(['ann@example.com'])
    expect(pm.unsuppressed).toEqual(['ann@example.com'])
    // An unticked sign-up box is recorded too, as proof of the default.
    await setConsent(ben, false, 'signup')
    expect(await h.deps.store.consentHistory(ben.id)).toMatchObject([{ optedIn: false, source: 'signup', note: 'box left unticked' }])
  })

  it('belongs to the login: a guardian viewing a dependent changes only their own, and dependents are never recipients', async () => {
    await h.callAs(ann.token, 'POST', '/api/household', { name: 'The Anns' })
    const hh = (await h.callAs<Household>(ann.token, 'POST', '/api/household/dependents', { legalName: 'Maya Ann', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json
    maya = hh.members.find((m) => m.kind === 'dependent')!.profileId
    await setConsent(ann, false, 'settings', { [PROFILE_HEADER]: maya })
    expect(await h.deps.store.currentConsent(maya)).toBeNull()
    expect((await h.deps.store.currentConsent(ann.id))!.optedIn).toBe(false)
    await setConsent(ann, true, 'settings', { [PROFILE_HEADER]: maya })
    // Even a consent row written straight into the table for a dependent reaches nobody (no login).
    await h.deps.store.addConsent(maya, { optedIn: true, source: 'import', wordingVersion: null, wording: null, ip: null, userAgent: null, note: null })
    expect(await ids('all_opted_in')).not.toContain(maya)
  })

  it('segments hold only opted-in, reachable, living logins', async () => {
    for (const who of [cat, dan, eve]) await setConsent(who, true)
    await h.deps.store.setSuppression(cat.id, 'hard_bounce')
    expect((await h.callAs(dan.token, 'DELETE', '/api/account', { confirm: 'DELETE' })).status).toBe(200)
    // dan's consent rows went with the account.
    expect(await h.deps.store.consentHistory(dan.id)).toEqual([])
    // An opted-in login whose address is one of ours or a broker's is never a recipient.
    await h.deps.store.ensureUser({ id: 'u_mailbox', email: 'someone.abcd@mail.localhost' })
    await h.deps.store.ensureCustomer('u_mailbox')
    await h.deps.store.addConsent('u_mailbox', { optedIn: true, source: 'import', wordingVersion: null, wording: null, ip: null, userAgent: null, note: null })
    // An unverified email is not a confirmed login email.
    await h.deps.store.ensureUser({ id: 'u_unverified', email: 'unverified@example.com' })
    await h.deps.store.ensureCustomer('u_unverified')
    await h.deps.db.update(authSchema.user).set({ emailVerified: false }).where(eq(authSchema.user.id, 'u_unverified'))
    await h.deps.store.addConsent('u_unverified', { optedIn: true, source: 'import', wordingVersion: null, wording: null, ip: null, userAgent: null, note: null })

    expect(await ids('all_opted_in')).toEqual([ann.id, eve.id].sort())
    expect(await ids('all_opted_in')).not.toContain(ben.id)
  })

  it('free_not_upgraded is empty in beta, unless the test flag is set; in live it leaves out paid accounts', async () => {
    expect(h.deps.env.billingMode).toBe('beta')
    expect(await ids('free_not_upgraded')).toEqual([])
    h.deps.env.marketing.betaFreeSegment = true
    expect(await ids('free_not_upgraded')).toEqual([ann.id, eve.id].sort())
    h.deps.env.marketing.betaFreeSegment = false
    h.deps.env.billingMode = 'live'
    await h.deps.store.saveEntitlement(eve.id, { plan: 'sepia', people: 1, period: 'yearly', status: 'active', source: 'web', productId: 'sepia_yearly', pendingProductId: null, expiresAt: Date.now() + 300 * DAY, graceExpiresAt: null, willRenew: true, managementUrl: null, sandbox: false, lastEventAt: null, refreshedAt: null })
    expect(await ids('free_not_upgraded')).toEqual([ann.id])
  })

  it('refuses to send without a postal address', async () => {
    h.deps.env.marketing.postalAddress = ''
    const dry = await sendCampaign(h.deps, CAMPAIGN, { segment: 'all_opted_in', confirm: false })
    expect(dry).toMatchObject({ dryRun: true, postalAddressMissing: true, toSend: 2, sent: 0 })
    await expect(sendCampaign(h.deps, CAMPAIGN, { segment: 'all_opted_in', confirm: true })).rejects.toBeInstanceOf(PostalAddressMissing)
    await expect(sendTest(h.deps, CAMPAIGN, ann.email)).rejects.toBeInstanceOf(PostalAddressMissing)
    expect(pm.sent).toEqual([])
    expect(await h.deps.store.getCampaign(CAMPAIGN.id)).toBeNull()
    h.deps.env.marketing.postalAddress = POSTAL
  })

  it('test sends go only to a confirmed login email', async () => {
    await expect(sendTest(h.deps, CAMPAIGN, 'stranger@example.com')).rejects.toThrow(/not the confirmed sign-in email/)
    await expect(sendTest(h.deps, CAMPAIGN, 'unverified@example.com')).rejects.toThrow(/not the confirmed sign-in email/)
    await sendTest(h.deps, CAMPAIGN, 'BEN@example.com')
    expect(pm.to('ben@example.com')).toHaveLength(1)
    expect(pm.to('ben@example.com')[0]!.subject).toBe('[Test] What happens after your free audit')
    pm.sent = []
  })

  it('sends a campaign once per account, even when run twice at the same time, with everything an email needs', async () => {
    const [a, b] = await Promise.all([
      sendCampaign(h.deps, CAMPAIGN, { segment: 'all_opted_in', confirm: true, sleep: async () => {} }),
      sendCampaign(h.deps, CAMPAIGN, { segment: 'all_opted_in', confirm: true, sleep: async () => {} }),
    ])
    expect(a.sent + b.sent).toBe(2)
    expect(pm.to(ann.email)).toHaveLength(1)
    expect(pm.to(eve.email)).toHaveLength(1)
    const again = await sendCampaign(h.deps, CAMPAIGN, { segment: 'all_opted_in', confirm: true, sleep: async () => {} })
    expect(again).toMatchObject({ alreadySent: 2, toSend: 0, sent: 0 })
    expect(pm.sent).toHaveLength(2)

    const mail = pm.to(ann.email)[0]!
    expect(mail.html).toContain(POSTAL)
    expect(mail.text).toContain(POSTAL)
    expect(mail.html).toContain('{{{ pm:unsubscribe }}}')
    expect(mail.html).toContain(mail.listUnsubscribeUrl.replace(/&/g, '&amp;'))
    expect(mail.text).toContain(mail.listUnsubscribeUrl)
    expect(mail.html).toContain('src="cid:sepia-logo"')
    expect(mail.html).not.toMatch(/<img[^>]+src="https?:/) // nothing loads from a server
    expect(mail.html).toContain('http://localhost:8081/pricing')
    expect(mail.tag).toBe(CAMPAIGN.id)
    const sends = await h.deps.store.listSends(CAMPAIGN.id)
    expect(sends.map((s) => s.status)).toEqual(['sent', 'sent'])
    expect(sends.every((s) => /^pm-\d+$/.test(s.messageId ?? ''))).toBe(true)

    // A second campaign right away waits: nobody gets two marketing emails within three days.
    const other = parseCampaign('---\nsubject: Another one\n---\nHi.\n', 'another.md')
    expect(await sendCampaign(h.deps, other, { segment: 'all_opted_in', confirm: false })).toMatchObject({ tooSoon: 2, toSend: 0 })
  })

  it('the one-click link unsubscribes without sign-in; a forged token does nothing', async () => {
    const url = new URL(pm.to(eve.email)[0]!.listUnsubscribeUrl)
    const token = url.searchParams.get('token')!
    expect(verifyUnsubscribeToken(h.deps.env.betterAuthSecret, token)).toEqual({ userId: eve.id, campaignId: CAMPAIGN.id })
    const forged = unsubscribeToken('another-secret-entirely-000000000000', eve.id, CAMPAIGN.id)
    expect(verifyUnsubscribeToken(h.deps.env.betterAuthSecret, forged)).toBeNull()
    expect((await h.app.request(`/api/marketing/unsubscribe?token=${encodeURIComponent(forged)}`)).status).toBe(400)
    expect((await h.deps.store.currentConsent(eve.id))!.optedIn).toBe(true)

    const page = await h.app.request(`${url.pathname}${url.search}`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('unsubscribed')
    expect(await h.deps.store.currentConsent(eve.id)).toMatchObject({ optedIn: false, source: 'unsubscribe_link', note: CAMPAIGN.id })
    expect(pm.suppressed).toContain(eve.email)
    // RFC 8058 one-click POST works too (and changes nothing more).
    const post = await h.app.request(`${url.pathname}${url.search}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' })
    expect(post.status).toBe(200)
    expect((await h.deps.store.consentHistory(eve.id)).filter((r) => r.source === 'unsubscribe_link')).toHaveLength(1)
    expect(await ids('all_opted_in')).not.toContain(eve.id)
  })

  it("syncs Postmark's SubscriptionChange and bounces on the broadcast stream only", async () => {
    const change = (email: string, stream: string, over: Record<string, unknown> = {}) => ({
      RecordType: 'SubscriptionChange',
      MessageID: null,
      ServerID: 1,
      MessageStream: stream,
      ChangedAt: new Date().toISOString(),
      Recipient: email,
      Origin: 'Recipient',
      SuppressSending: true,
      SuppressionReason: 'ManualSuppression',
      Tag: null,
      Metadata: {},
      ...over,
    })
    expect((await h.callAs(null, 'POST', '/api/mail/postmark', change(ann.email, 'product-updates'))).status).toBe(401)
    // The same change on a transactional stream is not about marketing.
    expect((await webhook(change(ann.email, 'outbound'))).json.outcomes).toEqual(['ignored'])
    expect((await h.deps.store.currentConsent(ann.id))!.optedIn).toBe(true)
    // A stale change (older than the newest consent record) does nothing.
    expect((await webhook(change(ann.email, 'product-updates', { ChangedAt: new Date(Date.now() - DAY).toISOString() }))).json.outcomes).toEqual(['unchanged'])
    // Unsubscribed through Postmark's own link.
    expect((await webhook(change(ann.email, 'product-updates'))).json.outcomes).toEqual(['opted_out'])
    expect(await h.deps.store.currentConsent(ann.id)).toMatchObject({ optedIn: false, source: 'postmark', note: 'ManualSuppression by Recipient' })
    // Unknown addresses are acknowledged and change nothing.
    expect((await webhook(change('nobody@example.com', 'product-updates'))).json.outcomes).toEqual(['unmatched'])

    // A hard bounce on the broadcast stream suppresses; a reactivation lifts it without opting anyone in.
    await setConsent(ben, true)
    const bounce = { RecordType: 'Bounce', Type: 'HardBounce', Email: ben.email, MessageStream: 'product-updates', BouncedAt: new Date().toISOString(), Inactive: true, Metadata: {} }
    expect((await webhook(bounce)).json.outcomes).toEqual(['suppressed'])
    expect((await consent(ben)).json).toMatchObject({ optedIn: true, suppressed: true })
    expect(await ids('all_opted_in')).not.toContain(ben.id)
    expect((await webhook(change(ben.email, 'product-updates', { SuppressSending: false, SuppressionReason: null, Origin: 'Customer' }))).json.outcomes).toEqual(['unsuppressed'])
    expect((await consent(ben)).json).toMatchObject({ optedIn: true, suppressed: false })
    // A spam complaint suppresses and withdraws consent.
    const complaint = { RecordType: 'SpamComplaint', Email: ben.email, MessageStream: 'product-updates', BouncedAt: new Date().toISOString(), Metadata: {} }
    expect((await webhook(complaint)).json.outcomes).toEqual(['opted_out'])
    expect((await consent(ben)).json).toMatchObject({ optedIn: false, suppressed: true })
  })

  it('is in the data export, for the login only', async () => {
    const names: Record<string, string> = {}
    for await (const e of exportEntries(h.deps, ann.id, false)) names[e.name] = typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')
    const m = JSON.parse(names['sepia-export/marketing.json']!)
    expect(m.productUpdates).toBe('off')
    expect(m.consentHistory.map((r: { source: string }) => r.source)).toEqual(['signup', 'settings', 'settings', 'settings', 'settings', 'postmark'])
    expect(m.consentHistory[0]).toMatchObject({ optedIn: true, ip: '203.0.113.7', wording: MARKETING_CONSENT_WORDING.text })
    expect(m.emailsSent).toMatchObject([{ campaign: CAMPAIGN.id, status: 'sent' }])
    const dependent: string[] = []
    for await (const e of exportEntries(h.deps, maya, true)) dependent.push(e.name)
    expect(dependent).not.toContain('sepia-export/marketing.json')
  })
})

describe.skipIf(!DATABASE_URL)('the lifecycle email', () => {
  let h: Harness
  const pm = new StubMarketing()
  const NOW = Date.now()

  beforeAll(async () => {
    h = await setup('dev', { marketingMail: pm, env: { MARKETING_AUTOMATIONS: 'on', COMPANY_POSTAL_ADDRESS: POSTAL, BILLING_MODE: 'live' } })
  })
  afterAll(async () => {
    await h?.close()
  })

  async function customer(email: string, opts: { optIn: boolean; auditFinishedAgo: number | null; listings: number; paid?: boolean }) {
    const id = (await signUp(h, email)).id
    if (opts.optIn) await h.deps.store.addConsent(id, { optedIn: true, source: 'settings', wordingVersion: MARKETING_CONSENT_WORDING.version, wording: MARKETING_CONSENT_WORDING.text, ip: null, userAgent: null, note: null })
    if (opts.auditFinishedAgo !== null) {
      const finishedAt = NOW - opts.auditFinishedAgo
      const scanId = await h.deps.store.createScan(id, { trigger: 'scheduled', mode: 'dry_run', sitesTotal: 8 })
      await h.deps.store.updateScan(id, scanId, { status: 'done', finishedAt, sitesSearched: 8 })
      for (let i = 0; i < opts.listings; i++) {
        await h.deps.store.upsertListing(id, { siteId: 'spokeo', listingUrl: `https://www.spokeo.com/p/${email}/${i}`, verdict: 'match', details: { name: 'X', age: null, locations: [], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId, now: finishedAt - 1000 })
      }
    }
    if (opts.paid) await h.deps.store.saveEntitlement(id, { plan: 'sepia', people: 1, period: 'yearly', status: 'active', source: 'web', productId: 'sepia_yearly', pendingProductId: null, expiresAt: NOW + 300 * DAY, graceExpiresAt: null, willRenew: true, managementUrl: null, sandbox: false, lastEventAt: null, refreshedAt: null })
    return id
  }

  it('goes once, a day after the first audit found listings, to opted-in free accounts only', async () => {
    const due = await customer('due@example.com', { optIn: true, auditFinishedAgo: 25 * 3_600_000, listings: 3 })
    await customer('early@example.com', { optIn: true, auditFinishedAgo: 2 * 3_600_000, listings: 2 })
    await customer('nothing@example.com', { optIn: true, auditFinishedAgo: 30 * 3_600_000, listings: 0 })
    await customer('optedout@example.com', { optIn: false, auditFinishedAgo: 30 * 3_600_000, listings: 2 })
    await customer('paid@example.com', { optIn: true, auditFinishedAgo: 30 * 3_600_000, listings: 2, paid: true })
    await customer('old@example.com', { optIn: true, auditFinishedAgo: 40 * DAY, listings: 2 })

    const first = await runAuditLifecycle(h.deps, NOW)
    expect(first).toMatchObject({ due: 1, sent: 1, failed: 0 })
    expect(pm.sent.map((m) => m.to)).toEqual(['due@example.com'])
    const mail = pm.sent[0]!
    expect(mail.subject).toBe('Your audit found 3 listings')
    expect(mail.text).toContain('See the plans')
    expect(mail.text).not.toMatch(/\bpay\b/i)
    expect(mail.html).toContain(POSTAL)
    expect((await h.deps.store.listSends(LIFECYCLE_AUDIT_ID)).map((s) => s.userId)).toEqual([due])

    // Every later run (hourly) leaves it alone.
    expect(await runAuditLifecycle(h.deps, NOW + 3_600_000)).toMatchObject({ due: 0, sent: 0 })
    expect(await runAuditLifecycle(h.deps, NOW + 2 * DAY)).toMatchObject({ sent: 1 }) // "early" is now due
    expect(pm.sent.map((m) => m.to)).toEqual(['due@example.com', 'early@example.com'])
    expect(pm.sent[1]!.subject).toBe('Your audit found 2 listings')
  })

  it('does nothing while MARKETING_AUTOMATIONS is off', async () => {
    await customer('later@example.com', { optIn: true, auditFinishedAgo: 26 * 3_600_000, listings: 1 })
    h.deps.env.marketing.automations = false
    expect(await runAuditLifecycle(h.deps, NOW)).toMatchObject({ due: 0, sent: 0 })
    h.deps.env.marketing.automations = true
    const r = await runAuditLifecycle(h.deps, NOW)
    expect(r.sent).toBe(1)
    expect(pm.sent.at(-1)!.subject).toBe('Your audit found 1 listing')
  })

  it('reads its copy from apps/api/marketing/lifecycle', () => {
    const c = auditLifecycleCampaign()
    expect(c.id).toBe(LIFECYCLE_AUDIT_ID)
    expect(c.body).toContain('{.button}')
  })
})
