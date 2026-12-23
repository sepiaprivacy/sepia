import { useMemo, useRef, type ComponentRef } from 'react'
import { Pressable, type ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import Animated, { FadeIn } from 'react-native-reanimated'
import type { Group } from '@sepia/contracts'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useDashboard, useMe } from '../../src/api'
import { useBilling } from '../../src/billing/useBilling'
import { config } from '../../src/lib/config'
import { ActivityRow, AgentStatus, TaskCard } from '../../src/components/dashboard'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Button, Card, Dot, ErrorState, Loading, Notice, Ring, SectionTitle, StackBar } from '../../src/components/ui'
import { Sepia } from '../../src/guide/Sepia'
import { FamilyCard } from '../../src/family/FamilyCard'
import { PeopleSearchCard } from '../../src/components/PeopleSearchCard'
import { useProfile } from '../../src/profile/ProfileProvider'
import { ProfileSwitcher } from '../../src/profile/ProfileSwitcher'
import { firstName, GROUPS, longDate, nf } from '../../src/lib/format'
import { AUDIT_ONLY_NOTE, needsYouNote } from '../../src/lib/words'
import { haptics } from '../../src/lib/haptics'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { space } from '../../src/theme/tokens'

export default function Home() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const me = useMe()
  const q = useDashboard()
  const billing = useBilling()
  const d = q.data
  const customer = me.data?.customer
  const name = firstName(customer?.legalName)
  const { activeId } = useProfile()
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const cardsAt = useRef(0)
  const counts = useMemo(() => {
    const out: Partial<Record<Group, number>> = {}
    for (const r of d?.requests ?? []) out[r.group] = (out[r.group] ?? 0) + 1
    return out
  }, [d?.requests])
  const openRequests = (filter: string) => {
    haptics.select()
    router.push({ pathname: '/requests', params: { filter } })
  }

  if (q.isPending || me.isPending) return <Loading label="Loading your dashboard" />

  const setupDone = customer?.onboardingStep === 'done'
  const revoked = customer?.authorizationRevokedAt != null
  // A managed adult said stop, from their own link. Nobody here can undo that, so nothing here offers to.
  const stoppedByThem = customer?.stoppedByPersonAt != null
  const paused = customer?.status === 'paused'
  // With plans enforced and none on this profile, nothing is sent: say so, and say where to change it.
  const noPlan = config.mode !== 'self' && billing.status?.mode === 'live' && billing.status.removal === false
  const auditOnly = me.data?.auditOnly === true
  const t = d?.totals
  const whom = activeId ? name || 'them' : 'you'
  const whose = activeId ? `${name || 'their'}'s` : 'your'

  return (
    <Screen
      scrollRef={scroll}
      onRefresh={() => Promise.all([q.refetch(), me.refetch()])}
      top={<ProfileSwitcher />}
      title={activeId ? `${name || 'Their'}'s dashboard` : name ? `Hi, ${name}` : 'Your dashboard'}
      subtitle={d && setupDone ? `${nf(d.requests.length)} companies on ${whose} list` : undefined}
      right={d && setupDone && !auditOnly ? <AgentStatus agent={d.agent} /> : undefined}
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}

      {stoppedByThem ? (
        <Notice tone="warn" icon="hand-left-outline">
          {name || 'The person this profile is about'} asked Sepia to stop on {longDate(customer!.stoppedByPersonAt)}. Nothing is sent, submitted or searched in {whose} name. Only {name || 'they'} can allow it again, from the private link Sepia emailed them. Everything done so far is still here.
        </Notice>
      ) : revoked ? (
        <Notice tone="warn" icon="hand-left-outline" action={<Button label="Read it and sign again" size="sm" variant="secondary" onPress={() => router.push('/authorization')} style={{ alignSelf: 'flex-start' }} />}>
          The authorization is withdrawn. Nothing is sent, submitted or searched in {whose} name. Everything done so far is still here.
        </Notice>
      ) : paused && setupDone ? (
        <Notice tone="warn" icon="pause-circle-outline" action={<Button label="Open Settings" size="sm" variant="secondary" onPress={() => router.push('/settings')} style={{ alignSelf: 'flex-start' }} />}>
          {activeId ? 'This agent' : 'Your agent'} is paused. No letters, replies or forms until it is resumed.
        </Notice>
      ) : null}

      {noPlan ? (
        <Card style={{ gap: space.md }}>
          <Text variant="headline">You are on the free audit</Text>
          <Text tone="muted">
            Sepia searches people-search sites and shows what it finds. It sends no letters and no opt-outs without a plan{t && t.queued ? `, so ${nf(t.queued)} requests are written and waiting` : ''}.
          </Text>
          <Button label="See plans" icon="arrow-forward" onPress={() => router.push('/plan')} style={{ alignSelf: 'flex-start' }} />
        </Card>
      ) : null}

      {auditOnly ? (
        <Notice icon="search-outline">
          This is an audit. {AUDIT_ONLY_NOTE}
        </Notice>
      ) : !setupDone ? (
        <Card style={{ gap: space.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
            <Sepia pose="neutral" size={72} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="headline">Removal is not set up yet</Text>
              <Text tone="muted" variant="callout">
                {noPlan
                  ? 'Your audit below is free and stays here. To have Sepia ask the brokers to delete your data, choose a plan and finish setup.'
                  : `Your audit is below. To have Sepia ask the brokers to delete ${activeId ? 'their' : 'your'} data, finish setup: a few steps, and nothing is sent until you approve it.`}
              </Text>
            </View>
          </View>
          <Button label="Set up removal" icon="arrow-forward" variant={noPlan ? 'secondary' : 'primary'} onPress={() => router.push('/onboarding')} style={{ alignSelf: 'flex-start' }} />
        </Card>
      ) : null}

      {d && t && setupDone && !auditOnly ? (
        <Animated.View entering={FadeIn.duration(300)} style={{ flexDirection: wide ? 'row' : 'column', gap: space.lg }}>
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.xl, flex: wide ? 1 : undefined, minWidth: wide ? 340 : undefined }}>
            <Ring value={t.confirmedDeleted} total={t.contacted}>
              <Text variant="number" accessibilityLabel={`${t.confirmedDeleted} brokers say they deleted your data`}>
                {t.confirmedDeleted}
              </Text>
              <Text variant="caption" tone="muted" center style={{ maxWidth: 84 }}>
                say they deleted
              </Text>
            </Ring>
            <View style={{ flex: 1, gap: 4 }}>
              <Text tone="muted">of {nf(t.contacted)} companies written to so far</Text>
              <View style={{ marginTop: space.sm, gap: 2 }}>
                <Line n={t.noRecord} label={`said they found no record of ${whom} (not counted as a removal)`} />
                <Line n={t.optedOut} label={`opted ${whom} out without confirming deletion`} />
                <Line n={t.queued} label="not written to yet" />
              </View>
              {t.contacted === 0 ? (
                <Text variant="caption" tone="faint" style={{ marginTop: space.sm }}>
                  {paused || noPlan ? 'No letters have gone out.' : 'The first letters go out shortly.'}
                </Text>
              ) : null}
            </View>
          </Card>
          <Card style={{ gap: space.lg, flex: wide ? 1.6 : undefined }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
              <Tile label="Waiting" value={t.waiting} group="waiting" sub={t.overdue ? `${t.overdue} past the date an answer was due` : 'for the broker to answer'} warn={t.overdue > 0} onPress={() => openRequests('waiting')} />
              <Tile label="With Sepia" value={t.withSepia ?? 0} group="working" sub="forms and confirmations in progress" onPress={() => openRequests('working')} />
              <Tile label="Needs you" value={d.tasks.length} group="needs_you" sub={needsYouNote(d.tasks)} onPress={() => (d.tasks.length ? scroll.current?.scrollTo({ y: cardsAt.current, animated: true }) : openRequests('needs_you'))} />
              <Tile label="Stuck" value={t.stuck} group="stuck" sub={t.stuck ? `${t.unreachable ?? 0} unreachable, ${t.escalated ?? 0} refused or silent` : 'none'} onPress={() => openRequests('stuck')} />
            </View>
            <View style={{ gap: space.sm }}>
              <Text variant="caption" tone="muted">
                Where the {nf(d.requests.length)} companies stand
              </Text>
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
      ) : null}

      {d && d.tasks.length > 0 ? (
        <Animated.View entering={FadeIn.delay(80).duration(300)} onLayout={(e) => (cardsAt.current = e.nativeEvent.layout.y)}>
          <SectionTitle title="Needs you" note="Each card can be dealt with here: read what it is about, then answer." />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md }}>
            {d.tasks.map((task) => (
              <TaskCard key={task.id} task={task} />
            ))}
          </View>
        </Animated.View>
      ) : d && setupDone ? (
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg }}>
          <Sepia pose="camouflage" size={72} />
          <View style={{ flex: 1 }}>
            <Text variant="bodyStrong">Nothing needs you.</Text>
            <Text tone="muted" variant="callout">
              {config.mode === 'self' ? 'When something does, a card appears here.' : 'When something does, a card appears here and we email you.'}
            </Text>
          </View>
        </Card>
      ) : null}

      <Animated.View entering={FadeIn.delay(100).duration(300)}>
        <PeopleSearchCard />
      </Animated.View>

      {customer?.mailbox ? (
        <Pressable role="link" accessibilityLabel="Open the mailbox: every letter and reply" onPress={() => router.push('/mailbox')}>
          {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg, backgroundColor: pressed || hovered ? c.sunken : c.surface }}>
              <Ionicons name="mail-open-outline" size={30} color={c.brand} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="bodyStrong">Mailbox</Text>
                <Text variant="callout" tone="muted">
                  Every letter sent in {whose} name and every reply, in full.
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={c.faint} />
            </Card>
          )}
        </Pressable>
      ) : null}

      <Animated.View entering={FadeIn.delay(110).duration(300)}>
        <FamilyCard />
      </Animated.View>

      {d && d.activity.length ? (
        <Animated.View entering={FadeIn.delay(140).duration(300)}>
          <SectionTitle title={activeId ? `Latest from ${name ? `${name}'s` : 'their'} agent` : 'Latest from your agent'} right={<Button label="See all" size="sm" variant="ghost" onPress={() => router.push('/activity')} />} />
          <Card style={{ paddingVertical: space.sm }}>
            {d.activity.slice(0, 6).map((a) => (
              <ActivityRow key={a.id} item={a} />
            ))}
          </Card>
        </Animated.View>
      ) : null}
    </Screen>
  )
}

function Line({ n, label }: { n: number; label: string }) {
  return (
    <Text variant="caption" tone="muted">
      <Text variant="caption" style={{ fontWeight: '700' }}>
        {n}
      </Text>{' '}
      {label}
    </Text>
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
