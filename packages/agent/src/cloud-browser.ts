// Short-lived AWS credentials for Amazon's cloud browser. The browser service visits untrusted sites, so it holds no AWS
// key: the API sends each job credentials that expire within the hour and can only open, drive and stop that browser.

import { GetFederationTokenCommand, STSClient } from '@aws-sdk/client-sts'
import type { CloudCredentials } from '@sepia/contracts'

const DURATION_S = 3600
/** Never hand out credentials with less than this left: a job may wait in the queue and then run for ten minutes. */
const MIN_LEFT_MS = 30 * 60_000

export function usesCloudBrowser(env: NodeJS.ProcessEnv): boolean {
  return [env.BROWSER_PROVIDER, ...(env.BROWSER_SEARCH_FALLBACKS ?? '').split(',')].some((p) => p?.trim().toLowerCase() === 'agentcore')
}

export function browserPolicy(region: string): string {
  return JSON.stringify({
    Version: '2012-10-17',
    Statement: [{ Effect: 'Allow', Action: ['bedrock-agentcore:StartBrowserSession', 'bedrock-agentcore:StopBrowserSession', 'bedrock-agentcore:ConnectBrowserAutomationStream'], Resource: `arn:aws:bedrock-agentcore:${region}:aws:browser/aws.browser.v1` }],
  })
}

/** Null when the cloud browser is not in use, or this process has no AWS key (then the browser service uses its own). */
export function createCloudCredentials(env: NodeJS.ProcessEnv, sts?: Pick<STSClient, 'send'>): (() => Promise<CloudCredentials>) | null {
  if (!usesCloudBrowser(env) || !env.AWS_ACCESS_KEY_ID?.trim()) return null
  const region = env.AGENTCORE_REGION?.trim() || 'us-east-1'
  const client = sts ?? new STSClient({ region })
  let held: { credentials: CloudCredentials; until: number } | null = null
  return async () => {
    if (held && held.until - Date.now() > MIN_LEFT_MS) return held.credentials
    const { Credentials: c } = await client.send(new GetFederationTokenCommand({ Name: 'sepia-browser', DurationSeconds: DURATION_S, Policy: browserPolicy(region) }))
    if (!c?.AccessKeyId || !c.SecretAccessKey || !c.SessionToken) throw new Error('AWS returned no credentials for the cloud browser')
    held = { credentials: { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken }, until: c.Expiration?.getTime() ?? Date.now() + DURATION_S * 1000 }
    return held.credentials
  }
}
