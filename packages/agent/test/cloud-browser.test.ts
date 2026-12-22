import { expect, it, vi } from 'vitest'
import { createBrowserClient } from '../src/browser.ts'
import { browserPolicy, createCloudCredentials } from '../src/cloud-browser.ts'

const env = { BROWSER_PROVIDER: 'agentcore', AWS_ACCESS_KEY_ID: 'AKIA', BROWSER_URL: 'http://browser' }
const sts = (minutes: number) => ({ send: vi.fn(async (_command: unknown) => ({ Credentials: { AccessKeyId: 'a', SecretAccessKey: 's', SessionToken: 't', Expiration: new Date(Date.now() + minutes * 60_000) } })) })

it('hands each job short-lived credentials that can only use the browser', async () => {
  const client = sts(60)
  const get = createCloudCredentials(env, client as never)!
  expect(await get()).toEqual({ accessKeyId: 'a', secretAccessKey: 's', sessionToken: 't' })
  await get()
  expect(client.send).toHaveBeenCalledTimes(1)
  const policy = JSON.parse(browserPolicy('us-east-1'))
  expect(policy.Statement).toHaveLength(1)
  expect(policy.Statement[0].Action.every((a: string) => /^bedrock-agentcore:\w*Browser/.test(a))).toBe(true)
  const old = sts(20)
  const again = createCloudCredentials(env, old as never)!
  await again()
  await again()
  expect(old.send).toHaveBeenCalledTimes(2) // too close to expiring to reuse
})

it('sends none unless the cloud browser is on', async () => {
  expect(createCloudCredentials({ ...env, BROWSER_PROVIDER: 'local' })).toBeNull()
  expect(createCloudCredentials({ BROWSER_PROVIDER: 'agentcore' })).toBeNull()
  expect(createCloudCredentials({ ...env, BROWSER_PROVIDER: '', BROWSER_SEARCH_FALLBACKS: 'cdp, agentcore' })).not.toBeNull()
  const bodies: Record<string, unknown>[] = []
  const fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return Response.json({ outcome: 'none', candidates: [], finalUrl: null, screenshot: null, notes: '', steps: 0, model: '', seconds: 1 })
  }) as typeof globalThis.fetch
  const req = { url: 'https://people.example/', domains: ['people.example'], inputs: { fullName: 'Jordan Lee' }, maxCandidates: 5, timeoutSeconds: 60 }
  await createBrowserClient({ BROWSER_URL: 'http://browser' }, { fetch }).search!(req)
  await createBrowserClient(env, { fetch, cloudCredentials: createCloudCredentials(env, sts(60) as never) }).search!(req)
  expect(bodies.map((b) => 'cloudCredentials' in b)).toEqual([false, true])
})
