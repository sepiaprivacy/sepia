import { Platform } from 'react-native'
import { File } from 'expo-file-system'
import { ACCOUNT_ROUTES, BILLING_ROUTES, HOUSEHOLD_ROUTES, MARKETING_ROUTES, PEOPLE_SEARCH_ROUTES, PROFILE_HEADER, PROFILE_ROUTES, PROGRESS_ROUTES, ROUTES, SIGNED_IN_ROUTES, type AccountDeleted, type AsksView, type AuthorizationView, type ComplaintPacket, type BillingStatus, type FirstLetters, type MarketingConsent, type Dashboard, type Household, type InfoTrail, type InformationView, type LetterPreview, type Me, type MessageDetail, type MessageRow, type NewsPage, type PageStory, type PeopleSearchReport, type ProgressReport, type ProgressView, type ReportsView, type RequestDetail, type RequestReport, type SearchHintsInput, type SearchReport, type SessionRow, type SharedView, type Task, type UpdateDetail } from '@sepia/contracts'
import { authCookieHeader } from '../auth/client'
import { config } from '../lib/config'
import { appHeaders, setOutdated } from '../lib/version'
import { NATIVE } from '../lib/platform'
import { fetchWithin, READ_MS, TooSlow, WRITE_MS } from '../lib/timeout'
import { downloadBlob, exportsDir, filenameFromDisposition, shareFile } from '../lib/files'
import { getActiveProfile } from './profile'
import { ApiError, type Api, type ExportResult } from './types'

const ALL_ROUTES = { ...ROUTES, ...HOUSEHOLD_ROUTES, ...ACCOUNT_ROUTES, ...PEOPLE_SEARCH_ROUTES, ...BILLING_ROUTES, ...MARKETING_ROUTES, ...PROFILE_ROUTES, ...PROGRESS_ROUTES, ...SIGNED_IN_ROUTES } as const
type RouteName = keyof typeof ALL_ROUTES
/** Routes that act on the signed-in user, not the active profile: they never carry X-Sepia-Profile. */
const HOUSEHOLD_ROUTE_NAMES = new Set<string>([...Object.keys(HOUSEHOLD_ROUTES), ...Object.keys(MARKETING_ROUTES), 'deleteAccount', 'purgeDependent', 'restoreDependent', 'shareView', 'sharedView', 'sharedStop', 'sharedStart', 'notifications', 'sessions', 'signOutEverywhere', 'pushToken', 'removePushToken'])

/** What a person sees when the API cannot be reached. A self-hoster is told where it was looked for. */
const OFFLINE = config.mode === 'cloud' ? "Can't reach Sepia. Check your connection and try again." : `Can't reach your Sepia API at ${config.apiUrl}. Check that it is running.`

/** On phones the session is the cookie from SecureStore above, and only that: never a copy the system kept. */
const CREDENTIALS = Platform.OS === 'web' ? 'include' : 'omit'

/** The device's time zone, when it knows one. */
function timeZone(): Record<string, string> {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    return tz ? { tz } : {}
  } catch {
    return {}
  }
}

/** Split a contracts route ("POST /api/tasks/:id/resolve") and fill its params. */
function route(name: RouteName, params: Record<string, string> = {}): { method: string; path: string } {
  const [method = 'GET', template = ''] = ALL_ROUTES[name].split(' ')
  const path = template.replace(/:([a-zA-Z]+)/g, (_, key: string) => encodeURIComponent(params[key] ?? ''))
  return { method, path }
}

/**
 * Customer routes carry `X-Sepia-Profile` when you are viewing someone else's
 * profile (a dependent you manage); household routes act on the user and never carry it.
 */
async function call<T>(name: RouteName, opts: { params?: Record<string, string>; query?: Record<string, string>; body?: unknown; /** Ask for this profile (null: one's own) instead of the open one. */ profile?: string | null } = {}): Promise<T> {
  const { method, path: bare } = route(name, opts.params)
  const query = Object.entries(opts.query ?? {}).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  const profile = opts.profile === undefined ? getActiveProfile() : opts.profile
  return ask<T>(method, query ? `${bare}?${query}` : bare, opts.body, profile && !HOUSEHOLD_ROUTE_NAMES.has(name) ? { [PROFILE_HEADER]: profile } : {})
}

/** The one place requests are made: `call` for customers' routes, src/admin/client.ts for the admin panel's. */
export async function ask<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...appHeaders, ...selfAuth(), ...extra }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const cookie = await authCookieHeader()
  if (cookie) headers.cookie = cookie
  const init: RequestInit = { method, headers, credentials: CREDENTIALS, body: body === undefined ? (method === 'POST' ? '{}' : undefined) : JSON.stringify(body) }
  const started = Date.now()
  const limit = method === 'GET' ? READ_MS : WRITE_MS
  let res: Response
  let text: string
  try {
    res = await (NATIVE ? fetchWithin(limit, config.apiUrl + path, init) : fetch(config.apiUrl + path, init))
    text = await res.text()
  } catch (e) {
    throw new ApiError(0, OFFLINE, e instanceof TooSlow || (NATIVE && Date.now() - started >= limit) ? 'too_slow' : null)
  }
  const data = text ? safeJson(text) : null
  if (!res.ok) throw errorFrom(res, data)
  return data as T
}

/** `{ error: code, message: human, ...details }` (older routes may send only `error` as text) -> ApiError. */
function errorFrom(res: Response, data: unknown): ApiError {
  const fromBody = data && typeof data === 'object' ? (data as { error?: unknown; message?: unknown }) : null
  const code = typeof fromBody?.error === 'string' && /^[a-z_]+$/.test(fromBody.error) ? fromBody.error : null
  if (code === 'app_outdated') setOutdated({ storeUrl: typeof (data as { storeUrl?: unknown }).storeUrl === 'string' ? (data as { storeUrl: string }).storeUrl : null })
  const detail = typeof fromBody?.message === 'string' ? fromBody.message : typeof fromBody?.error === 'string' && !code ? fromBody.error : null
  const message = detail || res.statusText || `Request failed (${res.status})`
  return new ApiError(res.status, message, code, fromBody as Record<string, unknown> | null)
}

/** Self mode: the local token stands in for a session (apps/api/src/local-guard.ts). Empty in every other mode. */
function selfAuth(): Record<string, string> {
  return config.selfToken ? { authorization: `Bearer ${config.selfToken}` } : {}
}

const exportFallbackName = () => `sepia-export-${new Date().toISOString().slice(0, 10)}.zip`

/**
 * GET /api/account/export for the active profile. Web: fetch with the browser's cookie, then save the blob. Native:
 * download straight to a file with the session cookie and profile header, then open the share sheet.
 */
async function exportData(): Promise<ExportResult> {
  return download(route('exportData').path, 'application/zip', exportFallbackName())
}

/** The complaint packet a card offers (GET /api/tasks/:id/packet): a text file the person files with the regulator. */
async function complaintPacket(taskId: string): Promise<ExportResult> {
  return download(route('taskPacket', { id: taskId }).path, 'text/plain', `sepia-complaint-packet-${new Date().toISOString().slice(0, 10)}.txt`)
}

async function complaintDocument(packetId: string): Promise<ExportResult> {
  return download(route('complaintDocument', { id: packetId }).path, 'text/plain', `sepia-complaint-packet-${new Date().toISOString().slice(0, 10)}.txt`)
}

/** A report as one page with everything in it (GET …/file): kept like the export. */
async function reportFile(kind: 'search' | 'request' | 'page', id: string): Promise<ExportResult> {
  const path = kind === 'search' ? route('searchFile', { id }).path : kind === 'request' ? route('requestFile', { ref: id }).path : route('pageFile', { id }).path
  return download(path, 'text/html', `sepia-report-${new Date().toISOString().slice(0, 10)}.html`)
}

async function download(path: string, mime: string, fallbackName: string): Promise<ExportResult> {
  const url = config.apiUrl + path
  const headers: Record<string, string> = { accept: mime, ...appHeaders, ...selfAuth() }
  const profile = getActiveProfile()
  if (profile) headers[PROFILE_HEADER] = profile

  if (Platform.OS === 'web') {
    let res: Response
    try {
      res = await fetch(url, { headers, credentials: 'include' })
    } catch {
      throw new ApiError(0, OFFLINE)
    }
    if (!res.ok) {
      const text = await res.text()
      throw errorFrom(res, text ? safeJson(text) : null)
    }
    const filename = filenameFromDisposition(res.headers.get('content-disposition'), fallbackName)
    downloadBlob(await res.blob(), filename)
    return { filename, via: 'download' }
  }

  const cookie = await authCookieHeader()
  if (cookie) headers.cookie = cookie
  let file: File
  try {
    // A directory destination: the file is named from Content-Disposition. Rejects on any non-2xx status.
    file = await File.downloadFileAsync(url, exportsDir(), { headers, idempotent: true })
  } catch (e) {
    const status = Number(String(e instanceof Error ? e.message : e).match(/\b([45]\d\d)\b/)?.[1] ?? 0)
    if (status === 429) throw new ApiError(429, 'Too many exports', 'export_rate_limited')
    if (status === 401) throw new ApiError(401, 'Signed out', 'unauthorized')
    if (status === 403) throw new ApiError(403, 'Forbidden', 'profile_forbidden')
    throw new ApiError(status, status ? `The download failed (${status}). Try again.` : OFFLINE)
  }
  const filename = file.name || fallbackName
  return { filename, via: (await shareFile(file, mime, filename)) ? 'share' : 'saved' }
}

/**
 * Headers for a non-JSON API resource (form-run screenshots), which also need the session and, for a dependent, the
 * profile header. For `fetch` only: an <Image> that asks for the address itself leaves the picture in the system's cache.
 */
export async function resourceHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...appHeaders, ...selfAuth() }
  const cookie = await authCookieHeader()
  if (cookie) headers.cookie = cookie
  const profile = getActiveProfile()
  if (profile) headers[PROFILE_HEADER] = profile
  return headers
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const httpApi: Api = {
  // With this device's time zone, so that email comes in the person's own morning.
  me: () => call<Me>('me', { query: timeZone() }),
  saveProfile: (input) => call<Me>('profile', { body: input }),
  addEmail: (address) => call<Me>('addEmail', { body: { address } }),
  setEmailLetters: (address, letters) => call<Me>('emailLetters', { body: { address, letters } }),
  authorize: (input) => call<Me>('authorize', { body: input }),
  letterPreview: () => call<LetterPreview>('letterPreview'),
  approveFirstLetters: () => call<Me>('approveFirstLetters'),
  dashboard: () => call<Dashboard>('dashboard'),
  request: (ref) => call<RequestDetail>('request', { params: { ref } }),
  resolveTask: (id, answer) => call<Task>('resolveTask', { params: { id }, body: answer === undefined ? {} : { answer } }),
  requestAnswer: (ref, answer) => call<RequestDetail>('requestAnswer', { params: { ref }, body: { answer } }),
  pauseAgent: () => call<void>('pauseAgent'),
  resumeAgent: () => call<void>('resumeAgent'),
  runAgent: () => call<void>('runAgent'),
  pushToken: (input) => call<void>('pushToken', { body: input }),
  removePushToken: (token) => call<void>('removePushToken', { body: { token } }),

  editProfile: (input) => call<Me>('editProfile', { body: input }),
  changeName: (input) => call<Me>('changeName', { body: input }),
  removeEmail: (address) => call<Me>('removeEmail', { body: { address } }),
  resendEmail: (address) => call<Me>('resendEmail', { body: { address } }),
  authorization: () => call<AuthorizationView>('authorization'),
  previewAuthorization: (legalName) => call<AuthorizationView>('previewAuthorization', { body: { legalName } }),
  revokeAuthorization: () => call<Me>('revokeAuthorization'),
  firstLetters: () => call<FirstLetters>('firstLetters'),
  messages: () => call<MessageRow[]>('messages'),
  message: (id) => call<MessageDetail>('message', { params: { id } }),
  task: (id, profile) => call<Task>('task', { params: { id }, profile }),
  setNotifications: (input) => call<Me>('notifications', { body: input }),
  progress: () => call<ProgressView>('progress'),
  progressSeen: () => call<void>('progressSeen'),
  update: (id) => call<UpdateDetail>('update', { params: { id } }),
  report: (kind) => call<ProgressReport>('report', { params: { kind } }),
  news: (before) => call<NewsPage>('news', before === undefined ? {} : { query: { before: String(before) } }),
  newsSeen: async (upTo) => void (await call('newsSeen', { body: { upTo } })),
  asks: () => call<AsksView>('asks'),
  answerAsk: (input) => call<AsksView>('answerAsk', { body: input }),
  putAwayAsk: (input) => call<AsksView>('putAwayAsk', { body: input }),
  recallAsk: (key) => call<AsksView>('recallAsk', { body: { key } }),
  reports: () => call<ReportsView>('reports'),
  search: (id) => call<SearchReport>('search', { params: { id } }),
  requestReport: (ref) => call<RequestReport>('requestReport', { params: { ref } }),
  pageStory: (id) => call<PageStory>('pageStory', { params: { id } }),
  reportFile,
  information: () => call<InformationView>('information'),
  informationTrail: (id) => call<InfoTrail>('informationTrail', { body: { id } }),
  removeInformation: (id) => call<InformationView>('removeInformation', { body: { id } }),
  sessions: () => call<SessionRow[]>('sessions'),
  signOutEverywhere: () => call<{ ok: true; ended: number }>('signOutEverywhere'),

  household: () => call<Household | null>('household'),
  createHousehold: (input) => call<Household>('createHousehold', { body: input }),
  invite: (input) => call<Household>('invite', { body: input }),
  revokeInvite: (profileId) => call<Household>('revokeInvite', { params: { profileId } }),
  acceptInvite: (token) => call<Household>('acceptInvite', { body: { token } }),
  addDependent: (input) => call<Household>('addDependent', { body: input }),
  removeMember: (profileId) => call<Household | null>('removeMember', { params: { profileId } }),
  leaveHousehold: () => call<null>('leave'),

  exportData,
  complaintPacket,
  complaintDocument,
  complaintFiled: (packetId) => call<ComplaintPacket>('complaintFiled', { params: { id: packetId } }),
  deleteAccount: (input) => call<AccountDeleted>('deleteAccount', { body: input }),
  purgeDependent: (profileId) => call<Household | null>('purgeDependent', { params: { profileId }, body: { confirm: 'DELETE' } }),
  restoreDependent: (profileId) => call<Household>('restoreDependent', { params: { profileId } }),
  shareView: (profileId, email) => call<{ ok: true }>('shareView', { params: { profileId }, body: { email } }),
  sharedView: (token) => call<SharedView>('sharedView', { body: { token } }),
  sharedStop: (token) => call<SharedView>('sharedStop', { body: { token } }),
  sharedStart: (token) => call<SharedView>('sharedStart', { body: { token } }),

  peopleSearch: () => call<PeopleSearchReport>('peopleSearch'),
  startScan: () => call<PeopleSearchReport>('startScan'),
  confirmListing: (id, isMe) => call<PeopleSearchReport>('confirmListing', { params: { id }, body: { isMe } }),
  pasteListing: (taskId, url) => call<Task>('pasteListing', { params: { id: taskId }, body: { url } }),
  searchHints: () => call<SearchHintsInput>('hints'),
  saveSearchHints: (input) => call<{ ruledOut: number }>('saveHints', { body: input }),
  billing: () => call<BillingStatus>('billing'),
  syncBilling: () => call<BillingStatus>('syncBilling'),
  redeemCode: (code) => call<BillingStatus>('redeemCode', { body: { code } }),
  marketingConsent: () => call<MarketingConsent>('marketingConsent'),
  setMarketingConsent: (input) => call<MarketingConsent>('setMarketingConsent', { body: input }),
}
