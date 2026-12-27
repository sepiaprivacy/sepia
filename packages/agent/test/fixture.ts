import type { BrokerRecord } from '@sepia/broker-data'
import { newRef, newRequest, transition, type Request } from '@sepia/core'
import { createAgentRunner, type SharedLimit } from '../src/index.ts'
import { createBrokerDirectory, letterQueue } from '../src/brokers.ts'
import { createFakeBrowser, createFakeMail, createMemoryStore, inbound, scriptedModel, type FillScript } from '../src/testing/index.ts'

export const T0 = Date.UTC(2027, 0, 4, 10, 0, 0)
export const DAY = 86_400_000

const b = (id: string, name: string, domain: string, deleteRequests: number, extra: Partial<BrokerRecord> = {}): BrokerRecord => ({
  id,
  name,
  email: `privacy@${domain}`,
  website: `https://${domain}`,
  privacyUrl: `https://${domain}/privacy-request`,
  domains: [domain],
  sources: ['test'],
  stats: { deleteRequests },
  ...extra,
})

export const BROKERS: BrokerRecord[] = [
  b('acme', 'Acme Data', 'acme-data.com', 5_000),
  b('peoplefind', 'PeopleFind', 'peoplefind.com', 9_000),
  b('datacorp', 'DataCorp', 'datacorp.io', 3_000),
  b('bigbroker', 'Big Broker', 'bigbroker.com', 12_000),
  b('smallfry', 'Small Fry', 'smallfry.net', 10),
  // Never written to for the Californian fixture: an EU-only broker and a platform (the person's own account).
  b('euonly', 'EU Only Data', 'euonly.eu', 100_000, { only: ['eu'] }),
  b('bigplatform', 'Big Platform', 'bigplatform.com', 90_000, { kind: 'platform' }),
  { id: 'formonly', name: 'Form Only', website: 'https://formonly.com', domains: ['formonly.com'], sources: ['test'], stats: { deleteRequests: 50_000 } },
]

export const USER = 'u1'

/**
 * Limits for the tests of how limits work: small, and the same whatever the plan's own numbers are (core `PLAN_NUMBERS`,
 * which spend.test.ts checks by themselves). $3 in 30 days and $25 in 12 months, $1.80 and $15 for each added person, and
 * half of each for scans.
 */
export const TEST_CAPS = { SPEND_CAP_MONTH_USD: '3', SPEND_CAP_YEAR_USD: '25', SPEND_CAP_ADDED_MONTH_USD: '1.80', SPEND_CAP_ADDED_YEAR_USD: '15', SPEND_CAP_SCAN_SHARE: '0.5' }

export function setup(opts: { env?: Record<string, string>; approved?: boolean; fill?: FillScript; removal?: () => boolean; held?: () => boolean; lettersWait?: () => boolean; active?: () => boolean; shared?: () => SharedLimit | null } = {}) {
  let now = T0
  const clock = () => now
  const brokers = createBrokerDirectory(BROKERS)
  const store = createMemoryStore({ brokerFor: (id) => brokers.get(id), clock })
  const mail = createFakeMail()
  const browser = createFakeBrowser(opts.fill)
  const model = scriptedModel()
  store.setProfile({
    userId: USER,
    legalName: 'Jordan Lee',
    replyTo: 'jordan.k7x2@mail.test',
    knownEmails: ['jordan@example.com'],
    city: 'Oakland',
    region: 'CA',
    country: 'US',
    jurisdiction: 'us-ca',
    firstLettersApprovedAt: opts.approved === false ? null : T0 - DAY,
    paused: false,
  })
  const env = { AGENT_MODEL: 'cheap', AGENT_MODEL_STRONG: 'strong', LETTERS_PER_DAY: '4', ...TEST_CAPS, ...opts.env }
  /** Errors the runner reported without stopping (a ledger write that failed). */
  const logged: { msg: string; fields?: Record<string, unknown> }[] = []
  const log = { error: (msg: string, fields?: Record<string, unknown>) => void logged.push({ msg, ...(fields ? { fields } : {}) }) }
  const runner = createAgentRunner({ store, mail, browser, env, harness: model.harness, brokers, now: clock, log, ...(opts.removal ? { removal: async () => opts.removal!() } : {}), ...(opts.held ? { held: async () => opts.held!() } : {}), ...(opts.lettersWait ? { lettersWait: async () => opts.lettersWait!() } : {}), ...(opts.active ? { active: async () => opts.active!() } : {}), ...(opts.shared ? { shared: async () => opts.shared!() } : {}) })

  const requestFor = async (brokerId: string): Promise<Request> => {
    const r = (await store.listRequests(USER)).find((x) => x.brokerId === brokerId)
    if (!r) throw new Error(`no request for ${brokerId}`)
    return r
  }
  /** A genuine reply from the broker, threaded under our letter. */
  const replyFrom = async (brokerId: string, text: string, over: Parameters<typeof inbound>[0] extends infer P ? Partial<P> : never = {}) => {
    const r = await requestFor(brokerId)
    const letter = mail.sent.find((m) => m.subject.includes(r.ref))!
    const broker = brokers.get(brokerId)!
    return store.deliver(USER, inbound({ from: broker.email!, to: letter.from, subject: `Re: ${letter.subject}`, text, inReplyTo: letter.messageId, at: now, ...over }))
  }

  return {
    store,
    mail,
    browser,
    model,
    runner,
    brokers,
    env,
    logged,
    requestFor,
    replyFrom,
    profile: async () => (await store.getProfile(USER))!,
    advance: (ms: number) => {
      now += ms
    },
    now: () => now,
  }
}

/**
 * The first turn of a customer, for a test about the `count` brokers that go first (Big Broker, PeopleFind, Acme Data,
 * DataCorp, in that order). The day's first letters go out by code on that turn, and no model is asked. The brokers
 * after those are skipped first (a closed request, as when a person leaves a broker out), so no later turn writes to
 * them and the test stays about the ones it names.
 */
export async function firstLetters(s: ReturnType<typeof setup>, count = 4) {
  const profile = (await s.store.getProfile(USER))!
  const rest = letterQueue(s.brokers, await s.store.listRequests(USER), profile.jurisdiction).slice(count)
  for (const q of rest) await s.store.saveRequest(USER, transition(q.draft ?? newRequest(newRef(), q.broker.id, profile.jurisdiction, 'email'), { type: 'skip', at: s.now() }).request)
  return s.runner.runTurn(USER, { type: 'tick' })
}
