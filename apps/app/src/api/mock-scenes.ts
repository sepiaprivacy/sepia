// The signed-in app in each of its states, for the mock (EXPO_PUBLIC_API_MOCK=1). Pick one with EXPO_PUBLIC_MOCK_SCENE=busy or, on the
// web, `?demo=dashboard&scene=busy`; the names are `SCENES` below. Without one, the older fixtures of mock.ts stay as they are and
// only the newer places (What's new, reports, your information, what would help) show the scene `busy`.
//
// scenes/*.json are not written by hand: they are what the API really answered for made-up accounts (apps/api/scripts/app-scenes.ts).
// Every time in them moves with today. Answers change the copy in memory, and a reload starts again.

import { stillInTime } from '@sepia/contracts'
import type { AsksView, InfoItem, MessageDetail, MessageRow, SearchHintsInput, UpdateDetail, BillingStatus, Dashboard, Household, InfoTrail, InformationView, Me, NewsPage, PageStory, PeopleSearchReport, ProgressView, ReportsView, RequestDetail, RequestReport, SearchReport } from '@sepia/contracts'
import { deliverText } from '../lib/files'
import { MOCK_SCREENSHOT, MOCK_SEARCH_PAGE } from './mock-people-search'
import { getActiveProfile } from './profile'
import { ApiError, type Api } from './types'

export const SCENES = ['searching', 'unsigned', 'first_week', 'busy', 'ask_first', 'quiet', 'nothing_found', 'came_back', 'forms_down', 'letters_held', 'email_bounced', 'paused', 'withdrawn', 'free_audit', 'family', 'stopped'] as const
export type SceneName = (typeof SCENES)[number]

interface SceneProfile {
  me: Me
  dashboard: Dashboard
  peopleSearch: PeopleSearchReport
  progress: ProgressView
  news: NewsPage
  asks: AsksView
  information: InformationView
  reports: ReportsView
  searches: Record<string, SearchReport>
  requests: Record<string, RequestReport>
  pages: Record<string, PageStory>
}
interface Scene {
  name: SceneName
  at: number
  billing: BillingStatus
  household: Household | null
  profiles: Record<string, SceneProfile>
  own: string
}

// Written out, so that a build for people drops the files: Metro folds this condition away before it follows a `require`.
const FILES: Partial<Record<SceneName, () => unknown>> =
  process.env.EXPO_PUBLIC_API_MOCK === '1' || process.env.EXPO_PUBLIC_API_MOCK === 'true'
    ? {
        searching: () => require('./scenes/searching.json'),
        unsigned: () => require('./scenes/unsigned.json'),
        first_week: () => require('./scenes/first_week.json'),
        busy: () => require('./scenes/busy.json'),
        ask_first: () => require('./scenes/ask_first.json'),
        quiet: () => require('./scenes/quiet.json'),
        nothing_found: () => require('./scenes/nothing_found.json'),
        came_back: () => require('./scenes/came_back.json'),
        forms_down: () => require('./scenes/forms_down.json'),
        letters_held: () => require('./scenes/letters_held.json'),
        email_bounced: () => require('./scenes/email_bounced.json'),
        paused: () => require('./scenes/paused.json'),
        withdrawn: () => require('./scenes/withdrawn.json'),
        free_audit: () => require('./scenes/free_audit.json'),
        family: () => require('./scenes/family.json'),
        stopped: () => require('./scenes/stopped.json'),
      }
    : {}

const asked = (typeof globalThis.location?.search === 'string' && /[?&]scene=(\w+)/.exec(globalThis.location.search)?.[1]) || process.env.EXPO_PUBLIC_MOCK_SCENE || ''
/** The scene that was asked for. Null: none. */
export const mockScene: SceneName | null = SCENES.find((s) => s === asked) ?? null

/** Moves every moment and every day by what has passed since the file was written, and puts the app's own pictures in. */
export function moved<T>(v: T, by: number): T {
  const walk = (x: unknown): unknown => {
    // Moments are in milliseconds; nothing else in an answer is a number of this size.
    if (typeof x === 'number') return x > 1.6e12 && x < 2.6e12 ? x + by : x
    if (typeof x === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(x)) return new Date(Date.parse(`${x}T12:00:00Z`) + Math.round(by / 86_400_000) * 86_400_000).toISOString().slice(0, 10)
      return x.startsWith('mock:') && x.endsWith('/screenshot') ? (x.includes('opt-out') || x.includes('form') ? MOCK_SCREENSHOT : MOCK_SEARCH_PAGE) : x
    }
    if (Array.isArray(x)) return x.map(walk)
    return x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)])) : x
  }
  return walk(v) as T
}

let open: Scene | null = null
function scene(): Scene {
  if (open) return open
  const file = FILES[mockScene ?? 'busy']?.() as Scene | undefined
  if (!file) throw new ApiError(404, 'There is no such scene.', 'not_found')
  return (open = moved(file, Date.now() - file.at))
}
const here = (): SceneProfile => {
  const s = scene()
  return s.profiles[getActiveProfile() ?? s.own] ?? s.profiles[s.own]!
}
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms))
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const read = async <T>(pick: () => T | undefined): Promise<T> => {
  await wait()
  const v = pick()
  if (v === undefined) throw new ApiError(404, 'Not found', 'not_found')
  return copy(v)
}

const PAGE = 30
/** Put away in this session, so that it can come back. */
const away = new Map<string, AsksView['items'][number]>()

type Reads = Pick<Api, 'news' | 'newsSeen' | 'asks' | 'answerAsk' | 'putAwayAsk' | 'recallAsk' | 'reports' | 'search' | 'requestReport' | 'pageStory' | 'reportFile' | 'information' | 'informationTrail' | 'removeInformation'>

export const sceneReads: Reads = {
  news: (before) =>
    read(() => {
      const { news } = here()
      const rest = before === undefined ? news.items : news.items.filter((i) => i.at < before)
      const items = rest.slice(0, PAGE)
      return { ...news, items, before: rest.length > PAGE ? items.at(-1)!.at : null, coming: before === undefined ? news.coming : [] }
    }),
  async newsSeen(upTo) {
    const { news } = here()
    news.readTo = Math.max(news.readTo, upTo)
    news.first = false
    for (const i of news.items) i.unread = i.at > news.readTo
    news.unread = news.items.filter((i) => i.unread).length
  },
  asks: () => read(() => here().asks),
  async answerAsk({ key, answer }) {
    const { asks } = here()
    asks.items = asks.items.filter((a) => a.key !== key)
    if (answer === 'unsure') asks.away++
    return read(() => asks)
  },
  async putAwayAsk({ key, for: how }) {
    const { asks } = here()
    const known = asks.put.find((x) => x.key === key)
    if (known) {
      known.ever = how === 'ever'
      return read(() => asks)
    }
    const a = asks.items.find((x) => x.key === key)
    if (!a) throw new ApiError(404, 'That question is not open any more.', 'not_found')
    if (!a.putAway.length) throw new ApiError(409, 'Work cannot go on without this, so it stays here.', 'cannot_put_away')
    away.set(key, a)
    asks.items = asks.items.filter((x) => x !== a)
    asks.away++
    asks.put.push({ key, title: a.title, ever: how === 'ever' })
    return read(() => asks)
  },
  async recallAsk(key) {
    const { asks } = here()
    const a = away.get(key)
    if (a) {
      away.delete(key)
      asks.items = [...asks.items, a].sort((x, y) => x.rank - y.rank || y.settles - x.settles)
      asks.away--
      asks.put = asks.put.filter((x) => x.key !== key)
    }
    return read(() => asks)
  },
  reports: () => read(() => here().reports),
  search: (id) => read(() => here().searches[id]),
  requestReport: (ref) => read(() => here().requests[ref]),
  pageStory: (id) => read(() => here().pages[id]),
  async reportFile(kind) {
    await wait()
    const filename = `sepia-${kind}-example.html`
    return { filename, via: await deliverText('<!doctype html><title>Example</title><p>The mock has no file. The API makes it.</p>', filename, 'text/html') }
  },
  information: () => read(() => here().information),
  informationTrail: (id) =>
    read((): InfoTrail | undefined => {
      const p = here()
      const g = p.information.groups.find((x) => x.items.some((i) => i.id === id))
      const item = g?.items.find((i) => i.id === id)
      if (!item?.value) return undefined
      const letters = Object.values(p.requests).flatMap((r) => r.steps.flatMap((s) => (s.proof?.type === 'letter' && s.proof.text.includes(item.value!.split(',')[0]!) ? [{ at: s.at, company: r.request.broker, ...s.proof }] : [])))
      const last = letters.sort((a, b) => b.at - a.at)[0]
      return { id, companies: letters.length, sites: [], firstAt: letters.at(-1)?.at ?? null, lastAt: last?.at ?? null, said: letters.length ? `${letters.length} of the companies in this example have had it so far.` : 'Nobody has had it from us.', letter: last ? { sent: true, at: last.at, company: last.company, to: last.to, subject: last.subject, text: last.text, marks: [item.value.split(',')[0]!] } : null }
    }),
  async removeInformation(id) {
    const { information } = here()
    for (const g of information.groups) {
      const i = g.items.findIndex((x) => x.id === id)
      const item = g.items[i]
      if (!item) continue
      if (!item.actions.includes('remove')) throw new ApiError(409, item.fixed ?? 'This cannot be removed.', 'cannot_remove')
      const others = g.items.some((x) => x !== item && x.field === item.field && x.value !== null)
      if (others) g.items.splice(i, 1)
      else g.items[i] = { ...item, id: item.field, value: null, status: 'missing', actions: ['add'], removing: null, email: null }
    }
    return read(() => information)
  },
}

/** What the older pages read, from the same made-up account. */
function detailOf(p: SceneProfile, ref: string): RequestDetail | undefined {
  const r = p.requests[ref]
  const row = p.dashboard.requests.find((x) => x.ref === ref)
  if (!row) return undefined
  return {
    request: { ...row, law: 'California Consumer Privacy Act', escalation: 0, jurisdiction: 'us-ca', binding: true, regulator: null },
    tasks: p.dashboard.tasks.filter((t) => t.ref === ref),
    answers: r?.answers ?? {},
    complaint: r?.complaint ? { id: r.complaint.id, companies: r.complaint.companies } : null,
    timeline: p.dashboard.activity.filter((e) => e.ref === ref),
    messages: (r?.steps ?? []).flatMap((s) => (s.proof && 'text' in s.proof ? [{ id: s.proof.messageId, direction: s.proof.type === 'letter' ? ('out' as const) : ('in' as const), at: s.at, from: s.proof.from, to: s.proof.to, subject: s.proof.subject, text: s.proof.text, classifiedAs: s.reply ?? null, quote: s.proof.type === 'reply' ? (s.proof.marks[0] ?? null) : null }] : [])),
    formRuns: [],
  }
}

/** Every letter and reply the scene knows: whole where a report holds it, and the quoted words where only the news does. */
function mail(p: SceneProfile): MessageDetail[] {
  const out = new Map<string, MessageDetail>()
  for (const r of Object.values(p.requests)) {
    for (const s of r.steps) {
      if (!s.proof || !('messageId' in s.proof)) continue
      const { proof: x } = s
      out.set(x.messageId, { id: x.messageId, direction: x.type === 'letter' ? 'out' : 'in', at: s.at, from: x.from, to: x.to, subject: x.subject, preview: x.text.replace(/\s+/g, ' ').slice(0, 120), text: x.text, ref: r.request.ref, broker: r.request.broker, verified: x.verified, classifiedAs: s.reply ?? null } as MessageDetail)
    }
  }
  const model = Object.values(p.requests).find((r) => r.steps.some((s) => s.proof?.type === 'letter'))
  const sent = model?.steps.find((s) => s.proof?.type === 'letter')?.proof
  const letter = sent && 'text' in sent ? sent.text : 'The letter.'
  for (const x of [...p.progress.proof, ...p.news.items.flatMap((i) => (i.proof ? [i.proof] : []))]) {
    if (out.has(x.id) || (x.kind !== 'reply' && x.kind !== 'letter')) continue
    const site = p.dashboard.requests.find((r) => r.ref === x.ref)?.site ?? 'company.example'
    const [from, to] = [`privacy@${site}`, p.me.customer?.mailbox ?? 'mailbox@mail.localhost']
    out.set(x.id, { id: x.id, direction: x.kind === 'reply' ? 'in' : 'out', at: x.at, from: x.kind === 'reply' ? from : to, to: x.kind === 'reply' ? to : from, subject: `Re: Deletion request [${x.ref}]`, preview: x.quote ?? '', text: x.quote ? `Hello,\n\n${x.quote}\n\nPrivacy Team, ${x.who}` : letter.replaceAll(model?.request.broker ?? '-', x.who), ref: x.ref, broker: x.who, verified: true, classifiedAs: null } as MessageDetail)
  }
  return [...out.values()].sort((a, b) => b.at - a.at)
}

const LISTS = { otherNames: 'otherNames', pastCities: 'pastCities', relatives: 'relatives', phones: 'phones' } as const
/** The details as the older form reads them, from what the page of information shows. */
function hintsOf(p: SceneProfile): SearchHintsInput {
  const all = p.information.groups.flatMap((g) => g.items).filter((i) => i.value !== null)
  const of = (f: InfoItem['field']) => all.filter((i) => i.field === f).map((i) => i.value!)
  const city = (v: string) => ({ city: v.split(',')[0]!.trim(), ...(v.includes(',') ? { region: v.split(',')[1]!.trim() } : {}) })
  return { birthYear: of('birthYear')[0] ? Number(of('birthYear')[0]) : null, otherNames: of('otherNames'), relatives: of('relatives'), phones: of('phones'), pastCities: of('pastCities').map(city) }
}
/** Puts saved details where the page shows them. */
function saveHints(p: SceneProfile, input: SearchHintsInput) {
  const put = (field: InfoItem['field'], values: string[]) => {
    const g = p.information.groups.find((x) => x.items.some((i) => i.field === field))
    if (!g) return
    const at = g.items.findIndex((i) => i.field === field)
    const model = g.items[at]!
    const rest = g.items.filter((i) => i.field !== field)
    const items = values.length ? values.map((value): InfoItem => ({ ...model, id: `${field}:${value}`, value, status: 'given', helps: null, actions: ['change', 'remove', ...(field === 'birthYear' || field === 'birthDate' ? [] : (['add'] as const))], removing: model.removing ?? 'We stop using it.' })) : [{ ...model, id: field, value: null, status: 'missing' as const, actions: ['add' as const] }]
    g.items = [...rest.slice(0, at), ...items, ...rest.slice(at)]
  }
  if (typeof input.webSearch === 'boolean' && p.information.engines) p.information.engines.on = input.webSearch
  for (const f of Object.values(LISTS)) if (input[f]) put(f, input[f]!.map((v) => (typeof v === 'string' ? v : v.region ? `${v.city}, ${v.region}` : v.city)))
  if (input.birthYear) put('birthYear', [String(input.birthYear)])
  if (input.birthDate) put('birthDate', [input.birthDate])
  if (input.sameNameRelative) put('sameNameRelative', [input.sameNameRelative.has ? `Yes${input.sameNameRelative.birthYear ? `, born ${input.sameNameRelative.birthYear}` : ''}` : 'No'])
  const done: Partial<Record<AsksView['items'][number]['kind'], boolean>> = { family: !!input.relatives?.length, phones: !!input.phones?.length, birth_year: !!input.birthYear, site_needs: !!input.birthYear || !!input.birthDate, other_names: !!input.otherNames?.length }
  p.asks.items = p.asks.items.filter((a) => !done[a.kind])
}

async function status(to: 'paused' | 'active'): Promise<void> {
  const p = here()
  if (p.me.customer) p.me.customer.status = to
  p.dashboard.agent.status = to === 'paused' ? 'paused' : 'idle'
  if (p.peopleSearch.case) p.peopleSearch.case.state = to === 'paused' ? 'paused' : 'quiet'
  await wait()
}

/** A message of ours, made of what the list of them says. */
function updateOf(p: SceneProfile, id: string): UpdateDetail | undefined {
  const row = p.progress.updates.find((u) => u.id === id)
  if (!row) return undefined
  const s = p.progress.standing
  return { ...row, message: { headline: row.headline, intro: '', marks: null, sections: [{ title: 'Where it stands', lines: [{ n: s.deleted, text: 'companies say they deleted you' }, { n: stillInTime(s), text: 'still have time to answer' }] }], paragraphs: [], button: { label: 'See it all', path: '/progress' } } } as unknown as UpdateDetail
}

/** The mock with a scene laid over it. Without one it is the mock as it was. */
export function inScene(base: Api): Api {
  if (!mockScene) return base
  return {
    ...base,
    me: () => read(() => here().me),
    dashboard: () => read(() => here().dashboard),
    peopleSearch: () => read(() => here().peopleSearch),
    progress: () => read(() => here().progress),
    household: () => read(() => scene().household),
    billing: () => read(() => scene().billing),
    request: (ref) => read(() => detailOf(here(), ref)),
    task: (id) => read(() => here().dashboard.tasks.find((t) => t.id === id)),
    async authorization() {
      const a = await base.authorization()
      const { me, information } = here()
      const name = me.customer?.legalName ?? ''
      const at = information.signed.at
      const own = (t: string) => t.replaceAll(a.signerName ?? '-', name).replace(/ on \w+ \d+, \d{4} \(UTC\)/, at ? ` on ${new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })} (UTC)` : '$&')
      return { ...a, text: own(a.text), signerName: name, revokedAt: information.signed.revokedAt, current: at ? { signedAt: at, signedName: name, onBehalfOf: null, text: own(a.text) } : null, history: [...(at ?? information.signed.revokedAt ? [{ kind: 'signed' as const, at: at ?? information.signed.revokedAt! - 40 * 86_400_000 }] : []), ...(information.signed.revokedAt ? [{ kind: 'revoked' as const, at: information.signed.revokedAt }] : [])] } as typeof a
    },
    message: (id) => read(() => mail(here()).find((m) => m.id === id)),
    messages: () => read((): MessageRow[] => mail(here()).map(({ text: _text, ...m }) => m)),
    update: (id) => read(() => updateOf(here(), id)),
    searchHints: () => read(() => hintsOf(here())),
    async saveSearchHints(input) {
      await wait()
      saveHints(here(), input)
      return base.saveSearchHints({})
    },
    async confirmListing(id, isMe) {
      const p = here()
      for (const s of p.peopleSearch.sites) for (const l of s.listings) if (l.id === id) Object.assign(l, isMe ? { status: 'confirmed', approvedAt: Date.now() } : { status: 'rejected' })
      p.asks.items = p.asks.items.flatMap((a) => (a.pages.some((x) => x.listingId === id) ? (a.pages.length > 1 ? [{ ...a, pages: a.pages.filter((x) => x.listingId !== id) }] : []) : [a]))
      return read(() => p.peopleSearch)
    },
    async resolveTask(id) {
      const p = here()
      const task = p.dashboard.tasks.find((t) => t.id === id)
      p.dashboard.tasks = p.dashboard.tasks.filter((t) => t !== task)
      p.asks.items = p.asks.items.filter((a) => !(a.do.type === 'task' && a.do.taskId === id))
      return read(() => task && { ...task, status: 'done' as const })
    },
    async setEmailLetters(address, yes) {
      const p = here()
      const from = p.information.groups.find((g) => g.items.some((i) => i.value === address))
      const i = from?.items.find((x) => x.value === address)
      const to = p.information.groups.find((g) => g.id === (yes && i?.email?.confirmedAt ? 'companies' : 'nobody'))
      if (from && to && i) {
        from.items = from.items.filter((x) => x !== i)
        to.items.unshift({ ...i, email: { ...i.email!, inLetters: yes && !!i.email!.confirmedAt }, actions: i.actions.map((a) => (a === 'letters_off' || a === 'letters_on' ? (yes ? 'letters_off' : 'letters_on') : a)) })
      }
      return read(() => p.me)
    },
    resendEmail: () => read(() => here().me),
    pauseAgent: () => status('paused'),
    resumeAgent: () => status('active'),
    async setNotifications(input) {
      const { me } = here()
      if (me.notifications) Object.assign(me.notifications, input.pace ? { email: true, pace: input.pace } : {}, input.email === undefined ? {} : { email: input.email }, input.discreet === undefined ? {} : { discreet: input.discreet }, { trouble: null })
      here().asks.items = here().asks.items.filter((a) => a.kind !== 'email_bounced')
      return read(() => me)
    },
  }
}
