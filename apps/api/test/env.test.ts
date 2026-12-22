import { describe, expect, it } from 'vitest'
import { loadEnv } from '../src/env.ts'

const cloud = { MODE: 'cloud', BETTER_AUTH_SECRET: 'x'.repeat(32), ENCRYPTION_KEY: 'k', PUBLIC_URL: 'https://api.example.com', APP_URL: 'https://app.example.com', MAIL_DRIVER: 'ses' }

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

describe('env: a custom model endpoint', () => {
  it('needs AGENT_MODEL, because the default model ids are OpenRouter ids', () => {
    expect(() => loadEnv({ MODE: 'dev', MODEL_BASE_URL: 'http://localhost:11434/v1' })).toThrow(/AGENT_MODEL is required with MODEL_BASE_URL/)
    expect(loadEnv({ MODE: 'dev', MODEL_BASE_URL: 'http://localhost:11434/v1', AGENT_MODEL: 'qwen3:14b' }).mode).toBe('dev')
  })
})
