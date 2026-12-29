import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useCallback } from 'react'
import type { Dashboard, NewsPage, ProgressReport } from '@sepia/contracts'
import { config, familiesEnabled } from '../lib/config'
import { NATIVE } from '../lib/platform'
import { useOutbox } from '../lib/undo'
import { api } from './client'

export const queryKeys = {
  me: ['me'] as const,
  dashboard: ['dashboard'] as const,
  letterPreview: ['letter-preview'] as const,
  request: (ref: string) => ['request', ref] as const,
  peopleSearch: ['people-search'] as const,
  hints: ['people-search-hints'] as const,
  /** Household queries are per user, not per profile: they survive a profile switch. */
  household: ['household'] as const,
  /** The login's own product-updates choice: per user, kept across profile switches. */
  marketing: ['marketing'] as const,
  authorization: ['authorization'] as const,
  firstLetters: ['first-letters'] as const,
  messages: ['messages'] as const,
  message: (id: string) => ['message', id] as const,
  task: (id: string) => ['task', id] as const,
  /** The login's own devices: per user. */
  sessions: ['sessions'] as const,
  progress: ['progress'] as const,
  report: (kind: string) => ['report', kind] as const,
  /** One message to the login: per user. */
  update: (id: string) => ['update', id] as const,
  news: ['news'] as const,
  asks: ['asks'] as const,
  reports: ['reports'] as const,
  search: (id: string) => ['search', id] as const,
  requestReport: (ref: string) => ['request-report', ref] as const,
  pageStory: (id: string) => ['page-story', id] as const,
  information: ['information'] as const,
  trail: (id: string) => ['trail', id] as const,
}

/** Product updates (opt-in email). Signed-in cloud/dev only; never per profile. */
export function useMarketingConsent(enabled = true) {
  return useQuery({ queryKey: queryKeys.marketing, queryFn: () => api.marketingConsent(), enabled: enabled && config.mode !== 'self' })
}

/** Query keys that belong to the active profile (cleared when you switch profiles). */
export const PROFILE_SCOPED = new Set(['me', 'dashboard', 'letter-preview', 'request', 'people-search', 'people-search-hints', 'billing', 'authorization', 'first-letters', 'messages', 'message', 'task', 'progress', 'report', 'news', 'asks', 'reports', 'search', 'request-report', 'page-story', 'information', 'trail'])

/** After an answer or a change: everything that is said about this person is asked again. */
export function useRefresh() {
  const qc = useQueryClient()
  // The household's own lines count the same pages and questions.
  return useCallback(() => qc.invalidateQueries({ predicate: (q) => PROFILE_SCOPED.has(String(q.queryKey[0])) || q.queryKey[0] === 'household' }), [qc])
}

export function useMe(enabled = true) {
  return useQuery({ queryKey: queryKeys.me, queryFn: () => api.me(), enabled })
}

/**
 * Self mode started with scripts/dev.sh --audit: Sepia searches and shows, and the API can send or submit nothing.
 * `fetch: false` only reads what is already known (for a part that is also shown before sign-in).
 */
export function useAuditOnly(fetch = true): boolean {
  return useMe(fetch).data?.auditOnly === true
}

/** The dashboard, refreshed every 30s while the app is in the foreground (focusManager pauses it otherwise). */
export function useDashboard() {
  // A card answered on this phone is gone at once, also while the answer can still be taken back (lib/undo.ts).
  const { answers } = useOutbox()
  const select = useCallback((d: Dashboard): Dashboard => (d.tasks.some((t) => answers.has(t.id)) ? { ...d, tasks: d.tasks.filter((t) => !answers.has(t.id)) } : d), [answers])
  return useQuery({ select, queryKey: queryKeys.dashboard, queryFn: () => api.dashboard(), refetchInterval: config.refreshMs, refetchIntervalInBackground: false })
}

/** The people-search report; polled every 5s while a scan runs. */
export function usePeopleSearch() {
  return useQuery({
    queryKey: queryKeys.peopleSearch,
    queryFn: () => api.peopleSearch(),
    refetchInterval: (q) => (q.state.data?.scan?.status === 'running' ? 5_000 : config.refreshMs),
    refetchIntervalInBackground: false,
  })
}

const NONE: readonly string[] = []
/**
 * The search engines that are asked about this person. Empty: none here, or they turned that off. It only reads what is already known, as it is
 * also used before sign-in: a page that needs it asks for the report itself.
 */
export function useSearchEngines(): readonly string[] {
  const web = useQuery({ queryKey: queryKeys.peopleSearch, queryFn: () => api.peopleSearch(), enabled: false }).data?.case?.web
  return web?.answer ? web.engines : NONE
}

/** Your household, or null. Never fetched in self mode. */
export function useHousehold(enabled = true) {
  return useQuery({
    queryKey: queryKeys.household,
    queryFn: () => api.household(),
    enabled: enabled && familiesEnabled,
    // Pending invites turn into members while you watch.
    refetchInterval: (q) => (q.state.data?.members.some((m) => m.status === 'invited') ? 10_000 : false),
  })
}

/** The authorization for the active profile: the text to sign now and the one in force. Never asked in self mode. */
export function useAuthorization(enabled = true) {
  return useQuery({ queryKey: queryKeys.authorization, queryFn: () => api.authorization(), enabled: enabled && config.mode !== 'self' })
}

export function useFirstLetters(enabled = true) {
  return useQuery({ queryKey: queryKeys.firstLetters, queryFn: () => api.firstLetters(), enabled })
}

export function useMessages() {
  return useQuery({ queryKey: queryKeys.messages, queryFn: () => api.messages(), refetchInterval: config.refreshMs, refetchIntervalInBackground: false })
}

export function useMessage(id: string) {
  return useQuery({ queryKey: queryKeys.message(id), queryFn: () => api.message(id), enabled: !!id })
}

/** The progress page: counted by the server at this moment, by the functions the emails are written with. */
export function useProgress(enabled = true) {
  return useQuery({ queryKey: queryKeys.progress, queryFn: () => api.progress(), enabled, refetchInterval: config.refreshMs, refetchIntervalInBackground: false })
}
export function useUpdate(id: string) {
  return useQuery({ queryKey: queryKeys.update(id), queryFn: () => api.update(id), enabled: !!id, staleTime: Infinity })
}
export function useReport(kind: ProgressReport['kind'], enabled = true) {
  return useQuery({ queryKey: queryKeys.report(kind), queryFn: () => api.report(kind), enabled, retry: false })
}

/** On a phone a card opens at once with what the dashboard already holds of it, which is all of it, and is then checked. */
export function useTask(id: string) {
  const qc = useQueryClient()
  return useQuery({ queryKey: queryKeys.task(id), queryFn: () => api.task(id), enabled: !!id, placeholderData: NATIVE ? () => qc.getQueryData<Dashboard>(queryKeys.dashboard)?.tasks.find((t) => t.id === id) : undefined })
}

const asOne = (d: InfiniteData<NewsPage, number | undefined>): NewsPage => ({ ...d.pages[0]!, items: d.pages.flatMap((p) => p.items), before: d.pages.at(-1)!.before })
/** What's new, page by page. The number at the top of every place is its first page's. */
export function useNews(enabled = true) {
  return useInfiniteQuery({
    queryKey: queryKeys.news,
    queryFn: ({ pageParam }) => api.news(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.before ?? undefined,
    select: asOne,
    enabled,
    refetchInterval: config.refreshMs,
    refetchIntervalInBackground: false,
  })
}
/** What would help most, strongest first. An answer that waits on this phone counts as given. */
export function useAsks() {
  const { answers } = useOutbox()
  const select = useCallback((d: Awaited<ReturnType<typeof api.asks>>) => (d.items.some((a) => a.do.type === 'task' && answers.has(a.do.taskId)) ? { ...d, items: d.items.filter((a) => !(a.do.type === 'task' && answers.has(a.do.taskId))) } : d), [answers])
  return useQuery({ select, queryKey: queryKeys.asks, queryFn: () => api.asks(), refetchInterval: config.refreshMs, refetchIntervalInBackground: false })
}
export function useReports() {
  return useQuery({ queryKey: queryKeys.reports, queryFn: () => api.reports(), refetchInterval: config.refreshMs, refetchIntervalInBackground: false })
}
export function useSearchReport(id: string) {
  return useQuery({ queryKey: queryKeys.search(id), queryFn: () => api.search(id), enabled: !!id, refetchInterval: (q) => (q.state.data?.status === 'running' ? 5_000 : false) })
}
export function useRequestReport(ref: string) {
  return useQuery({ queryKey: queryKeys.requestReport(ref), queryFn: () => api.requestReport(ref), enabled: !!ref })
}
export function usePageStory(id: string) {
  return useQuery({ queryKey: queryKeys.pageStory(id), queryFn: () => api.pageStory(id), enabled: !!id })
}
export function useInformation() {
  return useQuery({ queryKey: queryKeys.information, queryFn: () => api.information() })
}
/** Who has had one item so far. Asked for when somebody opens it. */
export function useTrail(id: string | null) {
  return useQuery({ queryKey: queryKeys.trail(id ?? ''), queryFn: () => api.informationTrail(id!), enabled: !!id, retry: false })
}
