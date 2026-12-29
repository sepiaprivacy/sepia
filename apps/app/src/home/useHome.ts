import { useAsks, useAuditOnly, useDashboard, useMe, usePeopleSearch, useProgress } from '../api'
import { useStanding } from '../billing/useStanding'
import { config } from '../lib/config'
import { firstName } from '../lib/format'
import { homeNames, homeNow, homeSaid, shownNames, type HomeFacts } from '../lib/home'
import { onHome } from '../lib/asks'
import { useProfile } from '../profile/ProfileProvider'

/** Everything Home says, from what the server answered. Null while the first answers are on their way. */
export function useHome() {
  const me = useMe()
  const dash = useDashboard()
  const search = usePeopleSearch()
  const progress = useProgress()
  const asks = useAsks()
  const standing = useStanding()
  const auditOnly = useAuditOnly()
  const { activeId } = useProfile()
  const customer = me.data?.customer
  const queries = [me, dash, search, progress, asks]
  const error = queries.find((q) => q.error)
  const ready = !!me.data && !!dash.data && !!search.data && !!progress.data
  const facts: HomeFacts = {
    name: activeId ? firstName(customer?.legalName) || 'them' : null,
    setUp: customer?.onboardingStep === 'done',
    paused: customer?.status === 'paused',
    revokedAt: customer?.authorizationRevokedAt ?? null,
    stoppedAt: customer?.stoppedByPersonAt ?? null,
    auditOnly,
    standing,
    trouble: dash.data?.agent.trouble ?? null,
    search: search.data,
    progress: progress.data,
    emails: config.mode !== 'self' && me.data?.notifications?.email !== false && !me.data?.notifications?.trouble,
    asked: !!asks.data?.items.length,
    now: Date.now(),
  }
  const said = homeSaid(facts)
  const names = homeNames(facts)
  const sites = names.reduce((n, g) => n + g.names.length, 0)
  return {
    ready,
    error: error?.error ?? null,
    /** The oldest of what is still on screen. */
    since: error ? Math.min(...queries.filter((q) => q.dataUpdatedAt).map((q) => q.dataUpdatedAt)) : undefined,
    refetch: () => Promise.all(queries.map((q) => q.refetch())),
    customer,
    facts,
    said,
    names,
    shown: shownNames(names, said.state, facts.trouble),
    now: homeNow(facts, said.state),
    asks: onHome(asks.data?.items ?? [], search.data?.mode, said.state === 'searching' && sites > 0),
    proof: progress.data?.proof ?? [],
    /** The newest message that was emailed to this login. */
    lastEmail: progress.data?.updates.find((u) => u.emailed) ?? null,
    /** Letters really go out while something else waits. */
    lettersGo: !facts.trouble && !facts.standing.held && !facts.standing.noPlan && (progress.data?.standing.toWrite ?? 0) > 0,
  }
}
export type HomeView = ReturnType<typeof useHome>
