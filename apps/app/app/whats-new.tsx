import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { router, useIsFocused } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { NewsComing, NewsItem } from '@sepia/contracts'
import { api, queryKeys, useMe, useNews, useRefresh } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Actions, ErrorState, Link, Section } from '../src/components/ui'
import { Wrong } from '../src/frame/Answered'
import { NewsProof } from '../src/frame/NewsProof'
import { Cap } from '../src/frame/sheets'
import { Statement, Statements } from '../src/frame/Statement'
import { config } from '../src/lib/config'
import { brandName, nf } from '../src/lib/format'
import { useConfirm } from '../src/components/Confirm'
import { haptics } from '../src/lib/haptics'
import { NOT_ME_DONE, notMeAsk } from '../src/lib/words'
import { pushAvailable } from '../src/lib/push'
import { around, Day, day, daysApart, many, month, Num, num, onDay } from '../src/lib/say'
import { People } from '../src/profile/People'
import { useDependentName } from '../src/profile/ProfileProvider'
import { dayText, paceSaid } from '../src/updates/words'

const comingSaid = (x: NewsComing): string =>
  x.kind === 'answers' ? `On ${dayText(x.day)} ${x.count === 1 ? 'one answer is' : `${nf(x.count)} answers are`} due.` : x.kind === 'search' ? `${around(x.at).replace(/^./, (y) => y.toUpperCase())} we search again.` : `${nf(x.left)} more ${many(x.left, 'letter goes', 'letters go')} out, the last around ${dayText(x.lastDay)}.`

/** "Friday." or, for things of several days, "Friday to yesterday." */
const when = (i: NewsItem): string => (daysApart(i.from, i.at) ? `${Day(i.from)} to ${day(i.at)}.` : `${Day(i.at)}.`)
/** What changes how somebody stands, or needs them. The rest is work going on, and is set smaller. */
const BIG: ReadonlySet<NewsItem['kind']> = new Set(['page_gone', 'back', 'refused', 'id_refused', 'question', 'failed', 'ours'])

/** Shown of what they read before. */
const KNOWN = 6

/** The day, and what more there is to say. How else it was told stands with what is new only: under the rest it would be on every line. */
const second = (i: NewsItem, fresh: boolean): string => [when(i), i.detail, !fresh ? '' : i.email ? (i.email.discreet ? `Your email ${onDay(i.email.at)} said only that there is something to read.` : `Also in your email ${daysApart(i.email.at, Date.now()) === 0 ? 'today' : onDay(i.email.at)}.`) : i.alerted ? 'Your phone showed an alert.' : ''].filter(Boolean).join(' ')

/**
 * What changed since they last looked: the one list of news, each with its proof. What was new when the page opened keeps its look until
 * they leave; the number at the top goes once it has really been on screen.
 */
export default function WhatsNew() {
  const gate = useAuthGate()
  const q = useNews(!gate)
  const qc = useQueryClient()
  const name = useDependentName()
  const me = useMe(!gate).data
  const d = q.data
  // As it was when the page opened.
  // Read, a group falls apart into its days: what they opened the page to stays as it was.
  const [came, setCame] = useState<{ readTo: number; first: boolean; fresh: NewsItem[] } | null>(null)
  useEffect(() => {
    if (d && !came) setCame({ readTo: d.readTo, first: d.first, fresh: d.items.filter((i) => i.at > d.readTo) })
  }, [d, came])
  const newest = d?.items[0]?.at
  const [all, setAll] = useState(false)
  // Only while the page is really in view.
  const there = useIsFocused()
  useEffect(() => {
    if (!there || !newest || !came || newest <= came.readTo) return
    const seen = setTimeout(() => void api.newsSeen(newest).then(() => qc.invalidateQueries({ queryKey: queryKeys.news }), () => {}), 2_000)
    return () => clearTimeout(seen)
  }, [there, newest, came, qc])
  if (gate) return gate
  if (!d || !came) return <Screen deep top={<People />} title={q.error ? undefined : 'One moment.'}>{q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}</Screen>
  const last = came.fresh[0]?.at ?? came.readTo
  const fresh = [...d.items.filter((i) => i.at > last), ...came.fresh]
  const seen = d.items.filter((i) => i.at <= came.readTo)
  // More are new than are loaded yet: the server's own count then stands.
  const n = seen.length || d.before === null ? fresh.length : Math.max(fresh.length, d.unread)
  const since = came.first ? 'in the last week' : `since ${Day(came.readTo).replace(/^(Today|Yesterday)$/, (x) => x.toLowerCase())}`
  const title = n ? `${Num(n)} ${many(n, 'thing')} ${since}.` : d.items.length ? `Nothing new ${came.first ? 'this week' : since}.` : 'Nothing has happened yet.'
  // What they know already does not make the page long: the rest is one press away.
  const known = all ? seen : seen.slice(0, KNOWN)
  const months = [...new Set(known.map((i) => month(i.at)))]
  const paces = config.mode === 'self' ? 'You run Sepia yourself, so it emails you nothing. Everything is here.' : paceSaid(me?.notifications, pushAvailable())
  const row = (i: NewsItem, tone: 'new' | 'seen') => <Item key={i.id} i={i} tone={tone} />
  const coming = d.coming.length ? (
    <Section title="Coming up">
      <View style={{ gap: 6 }}>
        {d.coming.slice(0, 2).map((x) => (
          <Text key={x.kind} tone="muted">
            {comingSaid(x)}
          </Text>
        ))}
      </View>
    </Section>
  ) : null
  return (
    <Screen
      deep
      top={<People />}
      title={title}
      first={(fresh.find((i) => i.proof && BIG.has(i.kind)) ?? fresh.find((i) => i.proof) ?? seen.find((i) => i.proof))?.id ?? null}
      proof={(id) => {
        const i = [...fresh, ...d.items].find((x) => x.id === id)
        return i?.proof ? <Proof i={i} name={name} /> : null
      }}
      onRefresh={() => q.refetch()}
    >
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
      {fresh.length ? <Statements>{fresh.map((i) => row(i, 'new'))}</Statements> : null}
      {coming}
      {seen.length ? (
        <View style={{ gap: 26 }}>
          <Text variant="small" tone="muted">
            {came.first ? 'Before that' : `You read to here ${onDay(came.readTo)}`}
          </Text>
          {months.map((m, k) => (
            <View key={m} style={{ gap: 12 }}>
              {k || months.length > 1 ? (
                <Text variant="heading" aria-level={2}>
                  {m}
                </Text>
              ) : null}
              <Statements>{known.filter((i) => month(i.at) === m).map((i) => row(i, 'seen'))}</Statements>
            </View>
          ))}
        </View>
      ) : null}
      {known.length < seen.length ? <Link role="button" label="Earlier" onPress={() => setAll(true)} /> : q.hasNextPage ? <Link role="button" label={q.isFetchingNextPage ? 'One moment' : 'Earlier'} onPress={() => void q.fetchNextPage()} /> : d.items.length ? <Link label="Everything is in Reports" onPress={() => router.push('/reports')} /> : null}
      <View>
        <Text variant="small" tone="muted">
          {paces}
        </Text>
        {config.mode === 'self' ? null : <Link quiet label="Change that" says="Change how we write to you" onPress={() => router.push('/settings')} />}
      </View>
    </Screen>
  )
}

function Item({ i, tone }: { i: NewsItem; tone: 'new' | 'seen' }) {
  const refresh = useRefresh()
  const [said, setSaid] = useState(false)
  const name = useDependentName()
  const confirm = useConfirm()
  const notMe = useMutation({
    mutationFn: () => api.confirmListing(i.notMe!, false),
    onSuccess: () => {
      haptics.success()
      setSaid(true)
      void refresh()
    },
  })
  return (
    <Statement id={i.id} tone={tone === 'new' && !BIG.has(i.kind) ? 'item' : tone} unread={tone === 'new'} title={i.title} detail={second(i, tone === 'new')} onPress={i.proof || i.to === '/whats-new' ? undefined : () => router.push(i.to as never)}>
      {said ? (
        <Text variant="small">{NOT_ME_DONE}</Text>
      ) : i.notMe && tone === 'new' ? (
        <Link role="button" quiet label={`This was not ${name ?? 'me'}`} says={`This was not ${name ?? 'me'}: ${i.title}`} busy={notMe.isPending} onPress={async () => (await confirm(notMeAsk(name))) && notMe.mutate()} style={{ marginTop: -12 }} />
      ) : null}
      <Wrong error={notMe.error} />
    </Statement>
  )
}

/** Shown by name before "All eleven". */
const NAMES = 6

function Proof({ i, name }: { i: NewsItem; name: string | null }) {
  const others = i.about.filter((a) => brandName(a.name) !== brandName(i.proof!.who))
  const [all, setAll] = useState(false)
  const shown = all ? others : others.slice(0, NAMES)
  return (
    <View>
      <Cap title={`${brandName(i.proof!.who)}, ${onDay(i.proof!.at)}`}>{i.proof!.text}</Cap>
      <NewsProof proof={i.proof!} name={name} more={others.length > 1 ? 2 : others.length ? 1 : 0} />
      {others.length ? (
        <View style={{ marginTop: 14 }}>
          <Text variant="small" tone="muted">
            {`The other ${others.length === 1 ? 'one' : num(others.length)}:`}
          </Text>
          <Actions>
            {shown.map((a) => (
              <Link key={a.to} label={brandName(a.name)} onPress={() => router.push(a.to as never)} />
            ))}
            {others.length > shown.length ? <Link role="button" quiet label={`${nf(others.length - shown.length)} more`} onPress={() => setAll(true)} /> : null}
          </Actions>
        </View>
      ) : null}
      {i.email ? <Link quiet label="Read the email about it" onPress={() => router.push(`/update/${i.email!.id}`)} style={{ marginTop: 6 }} /> : null}
    </View>
  )
}
