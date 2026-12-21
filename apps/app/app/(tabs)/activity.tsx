import { useMemo } from 'react'
import { View } from 'react-native'
import { useDashboard, type ActivityItem } from '../../src/api'
import { ActivityRow, AgentStatus } from '../../src/components/dashboard'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Card, ErrorState, Loading } from '../../src/components/ui'
import { Sepia } from '../../src/guide/Sepia'
import { dayLabel } from '../../src/lib/format'
import { space } from '../../src/theme/tokens'

/** The agent's feed, grouped by day. */
export default function Activity() {
  const q = useDashboard()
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
    <Screen title="Activity" subtitle="Everything your agent and the brokers did" onRefresh={() => q.refetch()} width="column" right={q.data ? <AgentStatus agent={q.data.agent} /> : undefined}>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {days.length === 0 && !q.error ? (
        <Card style={{ alignItems: 'center', gap: space.md, paddingVertical: space.xxl }}>
          <Sepia pose="thinking" size={110} />
          <Text tone="muted" center>
            Nothing yet. Your agent's first moves will show up here.
          </Text>
        </Card>
      ) : null}
      {days.map((d) => (
        <View key={d.label} style={{ gap: space.sm }}>
          <Text variant="micro" tone="faint" style={{ textTransform: 'uppercase' }} role="heading">
            {d.label}
          </Text>
          <Card style={{ paddingVertical: space.sm }}>
            {d.items.map((item) => (
              <ActivityRow key={item.id} item={item} />
            ))}
          </Card>
        </View>
      ))}
    </Screen>
  )
}
