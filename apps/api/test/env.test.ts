import { describe, expect, it } from 'vitest'
import { loadEnv } from '../src/env.ts'

// The company is named: opening sign-ups also needs that (waitlist.test.ts), and these tests are about the rest.
const cloud = { MODE: 'cloud', BETTER_AUTH_SECRET: 'x'.repeat(32), ENCRYPTION_KEY: 'k', PUBLIC_URL: 'https://api.example.com', APP_URL: 'https://app.example.com', MAIL_DRIVER: 'ses', COMPANY_POSTAL_ADDRESS: 'Example Labs LLC, 1 Example Street, Springfield, OH 45501' }

describe('env: Postmark outbound', () => {
  it('cloud with MAIL_OUTBOUND_DRIVER=postmark needs the server token and a webhook secret', () => {
    expect(() => loadEnv({ ...cloud, MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_WEBHOOK_SECRET: 's'.repeat(24) })).toThrow(/POSTMARK_SERVER_TOKEN/)
    expect(() => loadEnv({ ...cloud, MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_SERVER_TOKEN: 't' })).toThrow(/POSTMARK_WEBHOOK_SECRET/)
    expect(() => loadEnv({ ...cloud, MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_SERVER_TOKEN: 't', POSTMARK_WEBHOOK_SECRET: 'short' })).toThrow(/24\+/)
    expect(loadEnv({ ...cloud, MAIL_OUTBOUND_DRIVER: 'postmark', POSTMARK_SERVER_TOKEN: 't', POSTMARK_WEBHOOK_SECRET: 's'.repeat(24) }).mode).toBe('cloud')
  })

  it('SES-only cloud and dev need nothing new', () => {
    expect(loadEnv(cloud).mode).toBe('cloud')
    expect(loadEnv({ MODE: 'dev', MAIL_OUTBOUND_DRIVER: 'postmark' }).mode).toBe('dev')
  })
})

describe('env: money safety', () => {
  const live = { BILLING_MODE: 'live', REVENUECAT_SECRET_KEY: 'sk', REVENUECAT_WEBHOOK_AUTH: 'Bearer x' }

  it('the hosted service will not start with sign-ups open while every account is treated as paid', () => {
    expect(() => loadEnv({ ...cloud, WAITLIST_MODE: 'off' })).toThrow(/WAITLIST_MODE=off with BILLING_MODE=beta/)
    expect(() => loadEnv({ ...cloud, WAITLIST_MODE: 'off', BILLING_MODE: 'beta' })).toThrow(/ALLOW_OPEN_BETA/)
    // Billing live, the waitlist on, or the owner saying so in as many words: each is fine.
    expect(loadEnv({ ...cloud, WAITLIST_MODE: 'off', ...live }).waitlistMode).toBe('off')
    expect(loadEnv({ ...cloud, WAITLIST_MODE: 'on' }).billingMode).toBe('beta')
    expect(loadEnv(cloud).waitlistMode).toBe('on')
    expect(loadEnv({ ...cloud, WAITLIST_MODE: 'off', ALLOW_OPEN_BETA: '1' }).waitlistMode).toBe('off')
    expect(() => loadEnv({ ...cloud, WAITLIST_MODE: 'off', ALLOW_OPEN_BETA: 'no' })).toThrow(/ALLOW_OPEN_BETA/)
    // Your own machine is your own cost.
    expect(loadEnv({ MODE: 'dev' }).waitlistMode).toBe('off')
    expect(loadEnv({ MODE: 'self', ENCRYPTION_KEY: 'k' }).waitlistMode).toBe('off')
  })

  it('the launch state starts: sign-ups open, plans enforced, no store yet', () => {
    const launch = { ...cloud, WAITLIST_MODE: 'off', BILLING_MODE: 'live' }
    expect(loadEnv(launch)).toMatchObject({ waitlistMode: 'off', billingMode: 'live', revenuecatSecretKey: null, revenuecatWebhookAuth: null, outboundPaused: false })
    expect(loadEnv({ ...launch, OUTBOUND_PAUSED: '1' }).outboundPaused).toBe(true)
    // Half a store is a mistake, not a launch without one.
    expect(() => loadEnv({ ...launch, REVENUECAT_SECRET_KEY: 'sk' })).toThrow(/REVENUECAT_WEBHOOK_AUTH/)
    expect(() => loadEnv({ ...launch, REVENUECAT_WEBHOOK_AUTH: 'Bearer x' })).toThrow(/REVENUECAT_SECRET_KEY/)
    expect(() => loadEnv({ ...launch, COMPANY_POSTAL_ADDRESS: '' })).toThrow(/COMPANY_POSTAL_ADDRESS/)
  })

  it('open sign-ups never start with the staging redirect, which would catch other people’s sign-in links', () => {
    const launch = { ...cloud, WAITLIST_MODE: 'off', ...live }
    expect(() => loadEnv({ ...launch, MAIL_REDIRECT_TO: 'me@example.com' })).toThrow(/MAIL_REDIRECT_TO is set.*sign-in links.*OUTBOUND_PAUSED=1/)
    expect(loadEnv({ ...launch, MAIL_REDIRECT_TO: '  ' }).waitlistMode).toBe('off')
    // Staging, with sign-ups closed, may keep it. So may your own machine.
    expect(loadEnv({ ...cloud, MAIL_REDIRECT_TO: 'me@example.com' }).waitlistMode).toBe('on')
    expect(loadEnv({ MODE: 'dev', MAIL_REDIRECT_TO: 'me@example.com' }).waitlistMode).toBe('off')
  })

  it('open sign-ups never start while free accounts may call a model', () => {
    const launch = { ...cloud, WAITLIST_MODE: 'off', ...live }
    expect(() => loadEnv({ ...launch, PEOPLE_SEARCH_AI: 'on' })).toThrow(/PEOPLE_SEARCH_AI=on lets free accounts spend model money/)
    for (const fine of ['', 'paid', 'off']) expect(loadEnv({ ...launch, PEOPLE_SEARCH_AI: fine }).waitlistMode).toBe('off')
    // Every reason at once, so the operator fixes them in one go.
    expect(() => loadEnv({ ...cloud, WAITLIST_MODE: 'off', COMPANY_POSTAL_ADDRESS: '', MAIL_REDIRECT_TO: 'me@example.com' })).toThrow(/BILLING_MODE=beta[\s\S]*COMPANY_POSTAL_ADDRESS[\s\S]*MAIL_REDIRECT_TO/)
  })

  it('test purchases count in dev, not on the hosted service unless it says so', () => {
    expect(loadEnv({ MODE: 'dev' }).billingSandbox).toBe(true)
    expect(loadEnv(cloud)).toMatchObject({ billingSandbox: false, billingSandboxAllow: [] })
    expect(loadEnv({ ...cloud, BILLING_SANDBOX: 'on' }).billingSandbox).toBe(true)
    expect(loadEnv({ ...cloud, BILLING_SANDBOX_ALLOW: 'Review@Example.com, @team.example' }).billingSandboxAllow).toEqual(['review@example.com', 'team.example'])
    expect(() => loadEnv({ ...cloud, BILLING_SANDBOX: 'maybe' })).toThrow(/BILLING_SANDBOX/)
  })
})

describe('env: audit only', () => {
  const self = { MODE: 'self', ENCRYPTION_KEY: 'k', SELF_API_TOKEN: 't' }

  it('is off unless asked for, and is for self mode', () => {
    expect(loadEnv(self).auditOnly).toBe(false)
    expect(loadEnv({ ...self, AUDIT_ONLY: '' }).auditOnly).toBe(false)
    expect(loadEnv({ ...self, AUDIT_ONLY: '0' }).auditOnly).toBe(false)
    expect(loadEnv({ ...self, AUDIT_ONLY: '1' }).auditOnly).toBe(true)
    expect(() => loadEnv({ MODE: 'dev', AUDIT_ONLY: '1' })).toThrow(/AUDIT_ONLY is for MODE=self/)
    expect(() => loadEnv({ ...cloud, AUDIT_ONLY: '1' })).toThrow(/AUDIT_ONLY is for MODE=self/)
  })

  it('a typo stops the start instead of turning the full program on', () => {
    expect(() => loadEnv({ ...self, AUDIT_ONLY: 'ture' })).toThrow(/AUDIT_ONLY must be 1 or empty/)
  })

  it('needs no model setting to be complete, because no model is used', () => {
    expect(loadEnv({ ...self, AUDIT_ONLY: '1', MODEL_BASE_URL: 'http://localhost:11434/v1' }).auditOnly).toBe(true)
  })
})

describe('env: a custom model endpoint', () => {
  it('needs AGENT_MODEL, because the default model ids are OpenRouter ids', () => {
    expect(() => loadEnv({ MODE: 'dev', MODEL_BASE_URL: 'http://localhost:11434/v1' })).toThrow(/AGENT_MODEL is required with MODEL_BASE_URL/)
    expect(loadEnv({ MODE: 'dev', MODEL_BASE_URL: 'http://localhost:11434/v1', AGENT_MODEL: 'qwen3:14b' }).mode).toBe('dev')
  })
})
