import { useCallback, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { api, useDashboard, useMe, usePeopleSearch, useProgress, type ProgressView, type ProofItem } from '../../src/api'
import { ActivityRow, AgentStatus, TaskRow } from '../../src/components/dashboard'
import { Empty } from '../../src/components/Empty'
import { ProofPicture } from '../../src/updates/ProofPicture'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { ArrowLink, ErrorState, Loading, Row, Rows, Section } from '../../src/components/ui'
import { config } from '../../src/lib/config'
import { brandName, dayLabel, nf, shortDate, time } from '../../src/lib/format'
import { searchedLine } from '../../src/lib/words'
import { useDependentName } from '../../src/profile/ProfileProvider'
import { ViewingBanner } from '../../src/profile/ProfileSwitcher'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { radius, space } from '../../src/theme/tokens'
import { Lines, TwoTone } from '../../src/updates/blocks'
import { ListPanel } from '../../src/updates/ListPanel'
import { useUpdatesOn } from '../../src/updates/Choices'
import { dayBars, dayText, ONLY_NEEDS } from '../../src/updates/words'

const FEW = 4

/**
 * What was done, what came of it and what is next: the page every update opens. The numbers and most of the words come
 * from the server, from the functions the emails are written with, so the two never say different things.
 */
export default function Progress() {
  const { report } = useLocalSearchParams<{ report?: string }>()
  const q = useProgress()
  const dash = useDashboard()
  const setUp = useMe().data?.customer?.onboardingStep === 'done'
  const dependent = useDependentName()
  const search = usePeopleSearch().data
  const { wide } = useLayout()
  const v = q.data

  // "Since you were last here" starts again once the page has really been looked at. What is on it stays until the next visit.
  useFocusEffect(
    useCallback(() => {
      const seen = setTimeout(() => void api.progressSeen().catch(() => {}), 4000)
      return () => clearTimeout(seen)
    }, []),
  )

  if (report === 'ninety_days' || report === 'year') return <Redirect href={`/report/${report}`} />
  if (q.isPending) return <Loading label="Counting" />
  const whom = dependent ?? 'you'
  const tasks = dash.data?.tasks ?? []
  const steps = [...(dash.data?.activity ?? [])].sort((a, b) => b.at - a.at)
  const nothing = v && !v.standing.list && !v.standing.pages
  // The free audit: a search that is done is something to show, also when no page is certain.
  const searched = nothing && search ? searchedLine(search, dependent) : null

  return (
    <Screen title="Progress" top={<ViewingBanner />} onRefresh={() => Promise.all([q.refetch(), dash.refetch()])} right={dash.data && setUp ? <AgentStatus agent={dash.data.agent} /> : undefined}>
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}

      {tasks.length ? (
        <Section title={`Needs you · ${tasks.length}`}>
          {/* One line each: the cards themselves are on Home, and this page is about what was done. */}
          <Rows>
            {tasks.map((task, i) => (
              <TaskRow key={task.id} task={task} last={i === tasks.length - 1} />
            ))}
          </Rows>
        </Section>
      ) : null}

      {searched ? (
        <Section title="The search is done">
          <Text tone="muted">{searched}</Text>
          <ArrowLink label="Open the report" onPress={() => router.push('/people-search')} />
        </Section>
      ) : nothing ? (
        <Empty pose="sleeping">Nothing to show yet. When the search is done or the first letter is out, it is all here.</Empty>
      ) : v ? (
        <>
          <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? space.xxxl : space.xl, alignItems: wide ? 'flex-start' : 'stretch' }}>
            <View style={{ flex: wide ? 1 : undefined, gap: space.xl, minWidth: 0 }}>
              {v.headline ? <TwoTone headline={v.headline} /> : null}
              <Standing v={v} whom={whom} />
              {wide ? <Since v={v} /> : null}
            </View>
            <ListPanel marks={v.marks} whom={whom} style={wide ? { flex: 1 } : undefined} />
          </View>
          {wide ? null : <Since v={v} />}
          <Proof items={v.proof} />
          <Next v={v} />
          <Unable v={v} />
          {v.reports.length ? (
            <Section title="Reports">
              <Rows>
                {v.reports.map((kind, i) => (
                  <Row key={kind} label={kind === 'year' ? 'The year' : 'The first 90 days'} detail="Before and after, every written confirmation, and what did not work. To keep, or to show somebody." onPress={() => router.push(`/report/${kind}`)} last={i === v.reports.length - 1} />
                ))}
              </Rows>
            </Section>
          ) : null}
        </>
      ) : null}

      {v && !dependent ? <Messages v={v} /> : null}

      {steps.length ? (
        <Section title="Every step" note="What your agent and the companies did, one by one.">
          <Rows>
            {steps.slice(0, 5).map((a, i, all) => (
              <ActivityRow key={a.id} item={a} when={dayLabel(a.at) === 'Today' ? time(a.at) : shortDate(a.at)} last={i === all.length - 1} />
            ))}
          </Rows>
          <ArrowLink label="All of it" accessibilityLabel="See every step" onPress={() => router.push('/activity')} />
        </Section>
      ) : null}
    </Screen>
  )
}

function Standing({ v: { standing: s }, whom }: { v: ProgressView; whom: string }) {
  if (!s.written && !s.pages) return null
  return (
    <Lines
      lines={[
        ...(s.list ? [{ n: s.written, of: s.list, text: 'written to' }] : []),
        ...(s.written ? [{ n: s.answered, ...(s.answered <= s.written ? { of: s.written } : {}), text: 'answered' }] : []),
        ...(s.written ? [{ n: s.deleted, ...(s.deleted <= s.written ? { of: s.written } : {}), text: s.deleted === 1 ? `says it deleted ${whom}` : `say they deleted ${whom}` }] : []),
        ...(s.pages ? [{ n: s.pagesGone, of: s.pages, text: s.pagesGone === 1 ? 'page we checked is gone' : 'pages we checked are gone' }] : []),
      ]}
    />
  )
}

function Since({ v }: { v: ProgressView }) {
  return (
    <View style={{ gap: space.sm }}>
      <Text variant="headline">Since {dayLabel(v.recent.since) === 'Today' ? `${time(v.recent.since)} today` : dayLabel(v.recent.since) === 'Yesterday' ? 'yesterday' : shortDate(v.recent.since)}</Text>
      {v.recent.lines.length ? <Lines lines={v.recent.lines} /> : <Text tone="muted">Nothing new. {v.next.dates[0] ? 'The dates below are what we are waiting for.' : ''}</Text>}
    </View>
  )
}

// ───────────── proof ─────────────

const SAID = { company: 'The company says so', checked: 'We checked this ourselves' } as const
const OPENS: Record<ProofItem['kind'], string> = { letter: 'Read the letter', reply: 'Read the reply', form: 'Open the request', page: 'Open the listing' }
const pathOf = (p: ProofItem) => (p.kind === 'letter' || p.kind === 'reply' ? `/message/${p.id}` : p.kind === 'form' && p.ref ? `/request/${p.ref}` : '/people-search')

/** The newest real things behind the numbers, each as itself, each saying who it rests on. */
function Proof({ items }: { items: ProofItem[] }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const shown = all ? items : items.slice(0, FEW)
  return (
    <Section title="Proof" note="Everything here can be opened and read.">
      <View>
        {shown.map((p, i) => (
          <ProofRow key={`${p.kind}${p.id}`} p={p} first={i === 0} last={i === shown.length - 1} />
        ))}
      </View>
      {items.length > FEW ? <More open={all} n={items.length - FEW} onPress={() => setAll(!all)} /> : null}
    </Section>
  )
}

function ProofRow({ p, first, last }: { p: ProofItem; first: boolean; last: boolean }) {
  const { c } = useTheme()
  const { large } = useLayout()
  return (
    <View style={{ gap: space.md, paddingTop: first ? 0 : space.lg, paddingBottom: last ? 0 : space.lg, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: large ? 'column' : 'row', justifyContent: 'space-between', alignItems: large ? 'flex-start' : 'baseline', gap: large ? 0 : space.lg }}>
          <Text variant="bodyStrong" style={{ flexShrink: 1 }}>
            {brandName(p.who)}
          </Text>
          <Text variant="micro" tone="muted">
            {shortDate(p.at)}
          </Text>
        </View>
        <Text variant="callout">{p.text}</Text>
      </View>
      {p.quote ? (
        // Their own words, set as mail is set, with the ground of a marked line.
        <View style={{ borderWidth: 1, borderColor: c.line, borderRadius: radius.sm, padding: space.lg }}>
          <Text variant="mono" selectable>
            <Text variant="mono" style={{ backgroundColor: c.sunken }}>
              {p.quote}
            </Text>
          </Text>
        </View>
      ) : null}
      {p.kind === 'page' ? <ProofPicture picture={p.picture ?? null} before={p.at} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.xl }}>
        <ArrowLink label={OPENS[p.kind]} accessibilityLabel={`${OPENS[p.kind]}: ${brandName(p.who)}`} onPress={() => router.push(pathOf(p) as never)} />
        {p.said ? (
          <Text variant="caption" tone="muted">
            {SAID[p.said]}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

function More({ open, n, onPress }: { open: boolean; n: number; onPress: () => void }) {
  return (
    <Text variant="caption" role="button" aria-expanded={open} onPress={onPress} suppressHighlighting style={{ textDecorationLine: 'underline', alignSelf: 'flex-start', paddingVertical: 12 }}>
      {open ? 'Show fewer' : `Show ${n} more`}
    </Text>
  )
}

// ───────────── what comes next, and what did not work ─────────────

/** One bar for each day, as high as the number of companies that have to answer by it. */
function Calendar({ dates }: { dates: ProgressView['next']['dates'] }) {
  const { c } = useTheme()
  const bars = dayBars(dates)
  const most = Math.max(1, ...bars.map((b) => b.count))
  if (bars.length < 3) return null
  const total = dates.reduce((n, d) => n + d.count, 0)
  return (
    <View accessible role="img" accessibilityLabel={`${total} answers are due between ${dayText(bars[0]!.day)} and ${dayText(bars.at(-1)!.day)}`} style={{ gap: space.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 88, gap: bars.length > 50 ? 1 : 2, borderBottomWidth: 1, borderBottomColor: c.lineStrong }}>
        {bars.map((b) => (
          <View key={b.day} style={{ flex: 1, height: b.count ? Math.max(3, Math.round((b.count / most) * 86)) : 0, backgroundColor: c.ink }} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text variant="mono" tone="muted">
          {dayText(bars[0]!.day)}
        </Text>
        <Text variant="mono" tone="muted">
          {dayText(bars.at(-1)!.day)}
        </Text>
      </View>
    </View>
  )
}

function Next({ v: { next } }: { v: ProgressView }) {
  const { c } = useTheme()
  const first = next.dates[0]
  const total = next.dates.reduce((n, d) => n + d.count, 0)
  const rows: { label: string; detail: string; value: string }[] = [
    ...(next.letters ? [{ label: 'First letters still to go', detail: `About ${next.letters.perDay} a day, the last one around ${dayText(next.letters.lastDay)}.`, value: nf(next.letters.left) }] : []),
    ...(next.nextSearchAt ? [{ label: 'The next search', detail: next.lastSearch ? `The last one was on ${shortDate(next.lastSearch.at)}, across ${next.lastSearch.sites} ${next.lastSearch.sites === 1 ? 'site' : 'sites'}.` : 'People-search sites are looked at again in turns.', value: `around ${shortDate(next.nextSearchAt)}` }] : []),
  ]
  if (!first && !rows.length) return null
  return (
    <Section title="What comes next">
      {first ? (
        <View style={{ gap: space.lg }}>
          <View style={{ gap: space.xs }}>
            <Text variant="mono" style={{ fontSize: 30, lineHeight: 36, letterSpacing: -0.9 }}>
              {dayText(first.day)}
            </Text>
            <Text variant="callout" tone="muted">
              {first.count === 1 ? 'One company' : `${nf(first.count)} companies`} should have answered by then.{total > first.count ? ` ${nf(total - first.count)} more in the weeks after.` : ''} A company that stays silent gets a reminder and, where a privacy law binds it, a final notice after that.
            </Text>
          </View>
          <Calendar dates={next.dates} />
        </View>
      ) : null}
      {rows.length ? (
        <View style={first ? { borderTopWidth: 1, borderTopColor: c.line } : { marginTop: -space.md }}>
          {rows.map((r, i) => (
            <Row key={r.label} {...r} last={i === rows.length - 1} />
          ))}
        </View>
      ) : null}
    </Section>
  )
}

function Unable({ v }: { v: ProgressView }) {
  const [all, setAll] = useState(false)
  const s = v.standing
  const chased = [...(s.reminded ? [`${nf(s.reminded)} ${s.reminded === 1 ? 'has' : 'have'} a reminder`] : []), ...(s.noticed ? [`${nf(s.noticed)} ${s.reminded ? '' : s.noticed === 1 ? 'has ' : 'have '}a final notice`] : [])]
  const lines = [...(s.passed ? [{ n: s.passed, text: `let the date pass without a final answer.${chased.length ? ` ${chased.join(', ')}.` : ''}` }] : []), ...(s.noRecord ? [{ n: s.noRecord, text: s.noRecord === 1 ? 'says it found no record. We do not count that as a removal.' : 'say they found no record. We do not count that as a removal.' }] : []), ...(s.optedOut ? [{ n: s.optedOut, text: 'opted out, which is not a deletion' }] : []), ...(s.refused ? [{ n: s.refused, text: 'refused, or let every date pass' }] : [])]
  if (!lines.length && !v.unable.length) return null
  const shown = all ? v.unable : v.unable.slice(0, FEW)
  return (
    <Section title="What did not work" note="Said here before you have to look for it.">
      {lines.length ? <Lines lines={lines} /> : null}
      {shown.length ? (
        <View style={{ gap: space.xs }}>
          <Text variant="caption" tone="muted">
            {v.unable.length === 1 ? 'One company we' : `${nf(v.unable.length)} companies we`} could not reach or finish so far.{s.unableForGood ? ` ${v.unable.length === 1 ? 'It wants' : s.unableForGood === 1 ? 'One wants' : `${nf(s.unableForGood)} want`} something we do not hand over, such as an ID.` : ''}
          </Text>
          {shown.map((u, i) => (
            <Row key={u.ref} label={brandName(u.name)} detail={u.label} onPress={() => router.push(`/request/${u.ref}`)} last={i === shown.length - 1} />
          ))}
        </View>
      ) : null}
      {v.unable.length > FEW ? <More open={all} n={v.unable.length - FEW} onPress={() => setAll(!all)} /> : null}
    </Section>
  )
}

/** Every message, kept in full. What makes "only what needs me" and discreet emails complete. */
function Messages({ v }: { v: ProgressView }) {
  const [all, setAll] = useState(false)
  const updatesOn = useUpdatesOn()
  const shown = all ? v.updates : v.updates.slice(0, FEW + 1)
  const side: ReactNode = <ArrowLink label={updatesOn ? 'How often' : 'Settings'} accessibilityLabel={updatesOn ? 'Change how often Sepia writes' : 'Change whether Sepia emails you'} onPress={() => router.push('/settings')} />
  return (
    <Section title="Every message to you" note={config.mode === 'self' ? 'You run Sepia yourself, so it emails you nothing. Its messages are here.' : updatesOn ? 'Kept in full, also the ones that were not emailed.' : undefined} right={config.mode === 'self' ? undefined : side}>
      {shown.length ? (
        <Rows>
          {shown.map((u, i) => (
            <Row key={u.id} label={u.subject} detail={`${dayLabel(u.at)}${u.emailed ? '' : config.mode === 'self' ? '' : ' · not emailed'}`} onPress={() => router.push(`/update/${u.id}`)} last={i === shown.length - 1} />
          ))}
        </Rows>
      ) : (
        <Text tone="muted">{updatesOn ? 'None yet. The first one comes when there is something to say.' : ONLY_NEEDS.replace('your Progress page', 'this page')}</Text>
      )}
      {v.updates.length > FEW + 1 ? <More open={all} n={v.updates.length - FEW - 1} onPress={() => setAll(!all)} /> : null}
    </Section>
  )
}
