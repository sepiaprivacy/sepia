import { useMemo, useRef, type ComponentRef } from 'react'
import { Pressable, type ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import Animated, { FadeIn } from 'react-native-reanimated'
import type { Group } from '@sepia/contracts'
import { useDashboard, useMe, usePeopleSearch } from '../../src/api'
import { useBilling } from '../../src/billing/useBilling'
import { usePendingCode } from '../../src/billing/useRedeemCode'
import { useStanding } from '../../src/billing/useStanding'
import { config } from '../../src/lib/config'
import { useMotion } from '../../src/lib/motion'
import { ActivityRow, AgentStatus, TaskCard, TaskRow } from '../../src/components/dashboard'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { ArrowLink, Button, Dot, ErrorState, Loading, Notice, Row, Rows, Section, StackBar } from '../../src/components/ui'
import { Sepia } from '../../src/guide/Sepia'
import { FamilyCard } from '../../src/family/FamilyCard'
import { useDependentName, useProfile } from '../../src/profile/ProfileProvider'
import { ProfileSwitcher } from '../../src/profile/ProfileSwitcher'
import { inShort } from '../../src/lib/case'
import { dayLabel, firstName, GROUPS, longDate, nf, shortDate, time } from '../../src/lib/format'
import { AUDIT_ONLY_NOTE, codeFailed, lettersHeld, needsYouNote, NOT_FOR_SALE, NOT_IN_THIS_APP } from '../../src/lib/words'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { space } from '../../src/theme/tokens'

export default function Home() {
  const motion = useMotion()
  const { wide, phone } = useLayout()
  const me = useMe()
  const q = useDashboard()
  const billing = useBilling()
  const search = usePeopleSearch().data
  const dependent = useDependentName()
  const d = q.data
  const customer = me.data?.customer
  const name = firstName(customer?.legalName)
  const { activeId, household } = useProfile()
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const cardsAt = useRef(0)
  const counts = useMemo(() => {
    const out: Partial<Record<Group, number>> = {}
    for (const r of d?.requests ?? []) out[r.group] = (out[r.group] ?? 0) + 1
    return out
  }, [d?.requests])
  const openRequests = (filter: string) => {
    router.push({ pathname: '/requests', params: { filter } })
  }

  // Before any return: the code from sign-up that gave nothing, to say so where they would expect the plan.
  const code = usePendingCode()
  // With plans enforced and none on this profile, nothing is sent: say so, and say where to change it.
  const standing = useStanding()
  const { noPlan, held: lettersOnHold } = standing
  if (q.isPending || me.isPending) return <Loading label="Loading your dashboard" />

  const setupDone = customer?.onboardingStep === 'done'
  const revoked = customer?.authorizationRevokedAt != null
  // A managed adult said stop, from their own link. Nobody here can undo that, so nothing here offers to.
  const stoppedByThem = customer?.stoppedByPersonAt != null
  const paused = customer?.status === 'paused'
  const auditOnly = me.data?.auditOnly === true
  // Letters are held for everyone. Said here, once, to the people it concerns: those whose letters would be going out.
  const held = lettersOnHold && setupDone && !paused && !revoked && !stoppedByThem && !noPlan
  const t = d?.totals
  const whom = activeId ? name || 'them' : 'you'
  const whose = activeId ? `${name || 'their'}'s` : 'your'

  const counted = d && t && setupDone && !auditOnly
  const details = counted ? (
    <View style={{ gap: space.xs, maxWidth: 380 }}>
      <Line n={t.noRecord} label={`said they found no record of ${whom} (not counted as a removal)`} />
      <Line n={t.optedOut} label={`opted ${whom} out without confirming deletion`} />
      <Line n={t.queued} label="not written to yet" />
    </View>
  ) : null
  const groups = counted
    ? // The questions have a heading of their own with their number: a row that counts companies, at 0, would seem to deny them.
      GROUPS.filter((g) => counts[g.id] || (g.id === 'needs_you' && !d.tasks.length)).map((g) => (
        <Standing
          key={g.id}
          group={g.id}
          label={g.label}
          n={counts[g.id] ?? 0}
          sub={g.id === 'waiting' && t.overdue ? `${t.overdue} past the date an answer was due` : g.id === 'needs_you' ? needsYouLine(d.tasks, phone) : g.id === 'stuck' ? `${t.unreachable ?? 0} unreachable, ${t.escalated ?? 0} refused or silent` : g.id === 'removed' && t.optedOut ? `${t.confirmedDeleted} deleted, ${t.optedOut} opted out` : g.id === 'working' ? 'forms and confirmations in progress' : phone && g.id === 'closed' && t.noRecord ? `${t.noRecord} found no record of ${whom}, not counted as removed` : undefined}
          warn={g.id === 'waiting' && t.overdue > 0}
          onPress={() => (g.id === 'needs_you' && d.tasks.length ? scroll.current?.scrollTo({ y: cardsAt.current, animated: true }) : openRequests(g.id))}
        />
      ))
    : null
  // The same sentence as at the top of that page.
  const found = search ? inShort(search, { name: dependent, mode: search.mode, standing, auditOnly, c: search.case ?? null, now: Date.now() }) : ''
  // The first weeks: letters are out and nobody has confirmed yet. What was done is the letters, not a large 0.
  const started = !!(t && !t.confirmedDeleted && t.contacted)
  const stand = counted ? `Where the ${nf(d.requests.length)} companies stand` : ''

  const needsYou =
    d && d.tasks.length > 0 ? (
      <Animated.View entering={phone ? undefined : motion(FadeIn.delay(80).duration(300))} onLayout={(e) => (cardsAt.current = e.nativeEvent.layout.y)}>
        <Section title={`Needs you · ${d.tasks.length}`} stacked>
          {phone ? (
            <Rows>
              {d.tasks.map((task, i) => (
                <TaskRow key={task.id} task={task} last={i === d.tasks.length - 1} />
              ))}
            </Rows>
          ) : (
            <View style={{ marginTop: -space.xs }}>
              {d.tasks.map((task, i) => (
                <TaskCard key={task.id} task={task} last={i === d.tasks.length - 1} />
              ))}
            </View>
          )}
        </Section>
      </Animated.View>
    ) : d && setupDone && phone ? (
      <Section title="Nothing needs you" note={config.mode === 'self' ? 'When something does, it appears here.' : 'When something does, it appears here and we email you.'} right={<Sepia pose="camouflage" size={72} />} />
    ) : d && setupDone ? (
      <Section title="Nothing needs you" right={wide ? undefined : <Sepia pose="camouflage" size={64} style={{ marginTop: space.sm }} />}>
        <View style={{ flexDirection: 'row', gap: space.lg, alignItems: 'flex-start' }}>
          <Text tone="muted" style={{ flex: 1 }}>
            {config.mode === 'self' ? 'When something does, it appears here.' : 'When something does, it appears here and we email you.'}
          </Text>
          {wide ? <Sepia pose="camouflage" size={72} /> : null}
        </View>
      </Section>
    ) : null

  return (
    <Screen
      scrollRef={scroll}
      onRefresh={() => Promise.all([q.refetch(), me.refetch()])}
      top={<ProfileSwitcher />}
      title={activeId ? `${name || 'Their'}'s dashboard` : name ? `Hi, ${name}` : 'Your dashboard'}
      subtitle={d && setupDone && !phone ? `${nf(d.requests.length)} companies on ${whose} list` : undefined}
      right={d && setupDone && !auditOnly ? <AgentStatus agent={d.agent} /> : undefined}
    >
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}

      {stoppedByThem ? (
        <Notice tone="warn">
          {name || 'The person this profile is about'} asked Sepia to stop on {longDate(customer!.stoppedByPersonAt)}. Nothing is sent, submitted or searched in {whose} name. Only {name || 'they'} can allow it again, from the private link Sepia emailed them. Everything done so far is still here.
        </Notice>
      ) : revoked ? (
        <Notice tone="warn" action={<Button label="Read it and sign again" size="sm" variant="secondary" onPress={() => router.push('/authorization')} style={{ alignSelf: 'flex-start' }} />}>
          The authorization is withdrawn. Nothing is sent, submitted or searched in {whose} name. Everything done so far is still here.
        </Notice>
      ) : paused && setupDone ? (
        <Notice tone="warn" action={<Button label="Open Settings" size="sm" variant="secondary" onPress={() => router.push('/settings')} style={{ alignSelf: 'flex-start' }} />}>
          {activeId ? 'This agent' : 'Your agent'} is paused. No letters, replies or forms until it is resumed.
        </Notice>
      ) : null}

      {held ? <Notice>{lettersHeld((t?.contacted ?? 0) > 0 || !!search?.totals.checking || !!search?.totals.removed)}</Notice> : null}

      {noPlan ? (
        <Section title="You are on the free audit">
          <Text tone="muted">
            Sepia searches people-search sites and shows what it finds. With a plan it also asks the sites and the data brokers to delete {activeId ? 'their' : 'your'} data{t && t.queued ? `: ${nf(t.queued)} requests are queued for that` : ''}. {code?.error ? codeFailed(code.error) : billing.byCode ? NOT_FOR_SALE : billing.shut ? NOT_IN_THIS_APP : ''}
          </Text>
          {/* No button where there is nothing to do: plans cannot be had in this app yet. */}
          {billing.shut ? null : <Button label={billing.byCode ? 'Use a code' : 'See plans'} variant={billing.byCode ? 'secondary' : 'primary'} onPress={() => router.push('/plan')} style={{ alignSelf: 'flex-start' }} />}
        </Section>
      ) : null}

      {auditOnly ? (
        <Notice>This is an audit. {AUDIT_ONLY_NOTE}</Notice>
      ) : !setupDone && !noPlan ? (
        <Section title="Removal is not set up yet">
          <Text tone="muted">
            Your audit is below. To have Sepia ask the brokers to delete {activeId ? 'their' : 'your'} data, finish setup: a few steps, and nothing is sent until you approve it.
          </Text>
          <Button label="Set up removal" onPress={() => router.push('/onboarding')} style={{ alignSelf: 'flex-start' }} />
        </Section>
      ) : null}

      {counted ? (
        <Animated.View entering={motion(FadeIn.duration(300))} style={{ flexDirection: wide ? 'row' : 'column', columnGap: space.xxxl, rowGap: space.xl, alignItems: wide ? 'flex-end' : 'stretch' }}>
          <View style={{ flex: wide ? 1 : undefined, gap: space.md }}>
            <Text variant="figure" accessibilityLabel={started ? `${t.contacted} companies written to` : `${t.confirmedDeleted} brokers say they deleted your data`} style={wide ? { marginLeft: -8, fontSize: 184, lineHeight: 176, letterSpacing: -10 } : { marginLeft: -4 }}>
              {nf(started ? t.contacted : t.confirmedDeleted)}
            </Text>
            {started ? (
              <Text variant="headline">
                {t.contacted === 1 ? 'company' : 'companies'} written to in {whose} name.{' '}
                <Text variant="headline" role="none" tone="muted">
                  None has said yet that it deleted {activeId ? 'their' : 'your'} data.
                </Text>
              </Text>
            ) : (
              <Text variant="headline" style={{ maxWidth: 380 }}>
                {t.confirmedDeleted === 1 ? 'company says it' : 'companies say they'} deleted {activeId ? `${name || 'their'}'s` : 'your'} data,{' '}
                <Text variant="headline" role="none" tone="muted">
                  out of {nf(t.contacted)} written to so far.{t.contacted === 0 ? (paused || noPlan || held ? ' No letters have gone out.' : ' The first letters go out shortly.') : ''}
                </Text>
              </Text>
            )}
            {phone ? null : details}
          </View>
          {phone ? null : (
            <View style={{ flex: wide ? 1 : undefined, gap: space.md }}>
              <StackBar counts={counts} />
              <View>
                <Text variant="micro" tone="muted" style={{ paddingBottom: space.sm }}>
                  {stand}
                </Text>
                {groups}
              </View>
            </View>
          )}
        </Animated.View>
      ) : null}

      {/* A phone answers two questions before anything scrolls: what was done, and what needs me. The counts come after. */}
      {needsYou}
      {phone && counted ? (
        <Section title={stand}>
          <StackBar counts={counts} />
          <View style={{ marginBottom: -space.xs }}>{groups}</View>
        </Section>
      ) : null}

      <Animated.View entering={motion(FadeIn.delay(100).duration(300))}>
        <Section title="The record">
          <Rows>
            {search ? <Row label="People-search sites" detail={found} accessibilityLabel={`People-search sites. ${found}`} onPress={() => router.push('/people-search')} last={!customer?.mailbox} /> : null}
            {customer?.mailbox ? <Row label="Mailbox" detail={`Every letter sent in ${whose} name and every reply, in full.`} accessibilityLabel="Open the mailbox: every letter and reply" onPress={() => router.push('/mailbox')} last /> : null}
          </Rows>
        </Section>
      </Animated.View>

      {phone && !household ? null : (
        <Animated.View entering={motion(FadeIn.delay(110).duration(300))}>
          <FamilyCard />
        </Animated.View>
      )}

      {d && d.activity.length ? (
        <Animated.View entering={motion(FadeIn.delay(140).duration(300))}>
          <Section title={activeId ? `Latest from ${name ? `${name}'s` : 'their'} agent` : 'Latest from your agent'} right={<ArrowLink label="See all" accessibilityLabel="See all activity" onPress={() => router.push('/activity')} />}>
            <Rows>
              {d.activity.slice(0, 6).map((a, i, all) => (
                <ActivityRow key={a.id} item={a} when={dayLabel(a.at) === 'Today' ? time(a.at) : shortDate(a.at)} last={i === all.length - 1} />
              ))}
            </Rows>
          </Section>
        </Animated.View>
      ) : null}
    </Screen>
  )
}

/** The questions can be more than the companies counted beside them (one is not always about a company): say how. */
const needsYouLine = (tasks: Parameters<typeof needsYouNote>[0], above: boolean) => needsYouNote(tasks).replace(/^questions/, `${tasks.length} questions`).replace('below', above ? 'above' : 'below')

function Line({ n, label }: { n: number; label: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: space.md }}>
      <Text variant="mono" style={{ minWidth: 28 }}>
        {nf(n)}
      </Text>
      <Text variant="caption" tone="muted" style={{ flex: 1 }}>
        {label}
      </Text>
    </View>
  )
}

/** One line of the table: a group of requests, how many, and the way to them. */
function Standing({ group, label, n, sub, warn, onPress }: { group: Group; label: string; n: number; sub?: string; warn?: boolean; onPress: () => void }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  return (
    <Pressable role="link" accessibilityLabel={`${label}: ${n}.${sub ? ` ${sub}` : ''}`} onPress={onPress}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <View style={{ flexDirection: 'row', alignItems: scale > 1.2 ? 'flex-start' : 'center', gap: 10, minHeight: 44, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: c.line }}>
          {scale > 1.2 ? (
            <View style={{ height: 16 * scale, justifyContent: 'center' }}>
              <Dot group={group} />
            </View>
          ) : (
            <Dot group={group} />
          )}
          <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: space.md }}>
            <Text variant="micro" style={{ textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
              {label}
            </Text>
            {sub ? (
              <Text variant="caption" color={warn ? c.danger : c.muted}>
                {sub}
              </Text>
            ) : null}
          </View>
          <Text variant="mono">{nf(n)}</Text>
        </View>
      )}
    </Pressable>
  )
}
