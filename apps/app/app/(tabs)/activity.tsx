import { useMemo } from 'react'
import { useDashboard, useMe, type ActivityItem } from '../../src/api'
import { ActivityRow, AgentStatus } from '../../src/components/dashboard'
import { Empty } from '../../src/components/Empty'
import { Screen } from '../../src/components/Screen'
import { ErrorState, Loading, Rows, Section } from '../../src/components/ui'
import { dayLabel } from '../../src/lib/format'

/** The agent's feed, grouped by day. */
export default function Activity() {
  const q = useDashboard()
  // Before setup is done there is no agent at work yet, so nothing says when it runs next (as on Home).
  const setUp = useMe().data?.customer?.onboardingStep === 'done'
  const days = useMemo(() => {
    const out: { label: string; items: ActivityItem[] }[] = []
    for (const item of [...(q.data?.activity ?? [])].sort((a, b) => b.at - a.at)) {
      const label = dayLabel(item.at)
      const last = out[out.length - 1]
      if (last?.label === label) last.items.push(item)
      else out.push({ label, items: [item] })
    }
    return out
  }, [q.data?.activity])

  if (q.isPending) return <Loading label="Loading activity" />
  return (
    <Screen title="Activity" subtitle="Everything your agent and the brokers did." onRefresh={() => q.refetch()} width="column" right={q.data && setUp ? <AgentStatus agent={q.data.agent} /> : undefined}>
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
      {days.length === 0 && !q.error ? (
        <Empty pose="sleeping">Nothing yet. Your agent's first moves will show up here.</Empty>
      ) : null}
      {days.map((d) => (
        <Section key={d.label} title={d.label}>
          <Rows>
            {d.items.map((item, i) => (
              <ActivityRow key={item.id} item={item} last={i === d.items.length - 1} />
            ))}
          </Rows>
        </Section>
      ))}
    </Screen>
  )
}
