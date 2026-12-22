import { useMemo } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import Animated, { FadeIn } from 'react-native-reanimated'
import type { Group } from '@sepia/contracts'
import { useDashboard, useMe } from '../../src/api'
import { ActivityRow, AgentStatus, TaskCard } from '../../src/components/dashboard'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Button, Card, Dot, ErrorState, Loading, Ring, SectionTitle, StackBar } from '../../src/components/ui'
import { Sepia } from '../../src/guide/Sepia'
import { FamilyCard } from '../../src/family/FamilyCard'
import { PeopleSearchCard } from '../../src/components/PeopleSearchCard'
import { useProfile } from '../../src/profile/ProfileProvider'
import { ProfileSwitcher } from '../../src/profile/ProfileSwitcher'
import { firstName, GROUPS, nf, pct } from '../../src/lib/format'
import { haptics } from '../../src/lib/haptics'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { space } from '../../src/theme/tokens'

export default function Home() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const me = useMe()
  const q = useDashboard()
  const d = q.data
  const name = firstName(me.data?.customer?.legalName)
  const { activeId } = useProfile()
  const counts = useMemo(() => {
    const out: Partial<Record<Group, number>> = {}
    for (const r of d?.requests ?? []) out[r.group] = (out[r.group] ?? 0) + 1
    return out
  }, [d?.requests])
  const openRequests = (filter: string) => {
    haptics.select()
    router.push({ pathname: '/requests', params: { filter } })
  }

  if (q.isPending) return <Loading label="Loading your dashboard" />

  return (
    <Screen
      onRefresh={() => q.refetch()}
      top={<ProfileSwitcher />}
      title={activeId ? `${name || 'Their'}'s dashboard` : name ? `Hi, ${name}` : 'Your dashboard'}
      subtitle={d ? `${nf(d.totals.brokersKnown)} brokers on the registries` : undefined}
      right={d ? <AgentStatus agent={d.agent} /> : undefined}
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {d && d.totals.contacted === 0 && d.requests.length === 0 ? (
        <Card style={{ alignItems: 'center', gap: space.md, paddingVertical: space.xxl }}>
          <Sepia pose="thinking" size={120} />
          <Text variant="headline" center>
            Your agent is getting started
          </Text>
          <Text tone="muted" center>
            The first letters go out shortly. Pull down to refresh.
          </Text>
        </Card>
      ) : null}
      {d && d.requests.length > 0 ? (
        <>
          <Animated.View entering={FadeIn.duration(300)} style={{ flexDirection: wide ? 'row' : 'column', gap: space.lg }}>
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.xl, flex: wide ? 1 : undefined, minWidth: wide ? 340 : undefined }}>
              <Ring value={d.totals.removed} total={d.totals.contacted}>
                <Text variant="number" accessibilityLabel={`${pct(d.totals.removed, d.totals.contacted)} percent removed`}>
                  {pct(d.totals.removed, d.totals.contacted)}%
                </Text>
                <Text variant="caption" tone="muted">
                  removed
                </Text>
              </Ring>
              <View style={{ flex: 1, gap: 4 }}>
                <Text variant="display" style={{ fontVariant: ['tabular-nums'] }}>
                  {d.totals.removed}
                </Text>
                <Text tone="muted">of {d.totals.contacted} brokers contacted</Text>
                {/* The two lines add up to the number above. "No record found" is the broker's word, not a removal, so it is not here: it has its own group, Closed. */}
                <View style={{ marginTop: space.sm, gap: 2 }}>
                  <Text variant="caption" tone="muted">
                    <Text variant="caption" style={{ fontWeight: '700' }}>
                      {d.totals.confirmedDeleted}
                    </Text>{' '}
                    say they deleted your data
                  </Text>
                  <Text variant="caption" tone="muted">
                    <Text variant="caption" style={{ fontWeight: '700' }}>
                      {d.totals.optedOut}
                    </Text>{' '}
                    opted you out
                  </Text>
                  {d.totals.noRecord ? (
                    <Text variant="caption" tone="faint" style={{ marginTop: space.xs }}>
                      Not counted: {d.totals.noRecord} said they found no record of you.
                    </Text>
                  ) : null}
                </View>
              </View>
            </Card>
            <Card style={{ gap: space.lg, flex: wide ? 1.6 : undefined }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
                <Tile label="Waiting" value={d.totals.waiting} group="waiting" sub="legal clock running" onPress={() => openRequests('waiting')} />
                <Tile label="Needs you" value={d.tasks.length} group="needs_you" sub="decisions" onPress={() => openRequests('needs_you')} />
                <Tile label="Overdue" value={d.totals.overdue} group="stuck" sub={d.totals.overdue ? 'reminders sent' : 'none late'} warn={d.totals.overdue > 0} onPress={() => openRequests('overdue')} />
                <Tile label="Escalate" value={d.totals.stuck} group="stuck" sub="regulator next" onPress={() => openRequests('stuck')} />
              </View>
              <View style={{ gap: space.sm }}>
                <StackBar counts={counts} onPick={(g) => openRequests(g)} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg, rowGap: 4 }}>
                  {GROUPS.filter((g) => counts[g.id]).map((g) => (
                    <View key={g.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Dot group={g.id} />
                      <Text variant="caption" tone="muted">
                        {g.label}{' '}
                        <Text variant="caption" style={{ fontWeight: '700' }}>
                          {counts[g.id]}
                        </Text>
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </Card>
          </Animated.View>

          {d.tasks.length > 0 ? (
            <Animated.View entering={FadeIn.delay(80).duration(300)}>
              <SectionTitle title="Needs you" note="Only a person can answer these. Everything else is handled." />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
                {d.tasks.map((t) => (
                  <TaskCard key={t.id} task={t} />
                ))}
              </View>
            </Animated.View>
          ) : (
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
              <Sepia pose="camouflage" size={72} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyStrong">Nothing needs you.</Text>
                <Text tone="muted" variant="callout">
                  Your agent is handling everything. We'll notify you if that changes.
                </Text>
              </View>
            </Card>
          )}

          <Animated.View entering={FadeIn.delay(100).duration(300)}>
            <PeopleSearchCard />
          </Animated.View>

          <Animated.View entering={FadeIn.delay(110).duration(300)}>
            <FamilyCard />
          </Animated.View>

          <Animated.View entering={FadeIn.delay(140).duration(300)}>
            <SectionTitle title={activeId ? `Latest from ${name ? `${name}'s` : 'their'} agent` : 'Latest from your agent'} right={<Button label="See all" size="sm" variant="ghost" onPress={() => router.push('/activity')} />} />
            <Card style={{ paddingVertical: space.sm }}>
              {d.activity.slice(0, 6).map((a) => (
                <ActivityRow key={a.id} item={a} />
              ))}
            </Card>
          </Animated.View>
        </>
      ) : null}
    </Screen>
  )
}

function Tile({ label, value, group, sub, warn, onPress }: { label: string; value: number; group: Group; sub: string; warn?: boolean; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      role="button"
      accessibilityLabel={`${label}: ${value}. ${sub}`}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexGrow: 1, flexBasis: 130, padding: space.md, borderRadius: 12, backgroundColor: pressed || hovered ? c.sunken : 'transparent', gap: 2 })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Dot group={group} />
        <Text variant="caption" tone="muted">
          {label}
        </Text>
      </View>
      <Text variant="number">{value}</Text>
      <Text variant="caption" color={warn ? c.danger : c.faint} style={warn ? { fontWeight: '700' } : undefined}>
        {sub}
      </Text>
    </Pressable>
  )
}
