import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { AccessibilityInfo, Pressable, View, type ScrollView, type Text as RNText } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Ask, AsksView } from '@sepia/contracts'
import { api, queryKeys, useAsks, useRefresh } from '../src/api'
import { AfterSaid, type After } from '../src/asks/After'
import { Question } from '../src/asks/Question'
import { useAuthGate } from '../src/auth/guard'
import { Panel, Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Actions, Button, ErrorState, Link } from '../src/components/ui'
import { Answered, Wrong } from '../src/frame/Answered'
import { Opens } from '../src/frame/Statement'
import { OnInk } from '../src/frame/OnInk'
import { Seen } from '../src/frame/Seen'
import { Cap, PageSheet } from '../src/frame/sheets'
import { asksSaid, restSaid } from '../src/lib/asks'
import { haptics } from '../src/lib/haptics'
import { NATIVE } from '../src/lib/platform'
import { listed, Num, num } from '../src/lib/say'
import { outbox, useOutbox } from '../src/lib/undo'
import { People } from '../src/profile/People'
import { useDependentName } from '../src/profile/ProfileProvider'
import { useLayout } from '../src/theme/ThemeProvider'
import { margin } from '../src/theme/tokens'

/**
 * What would help, strongest first, each answered in place. Opened for one of them (`ask`), that one is the page, and the others wait
 * behind one line. The pages a question is about lie beside it.
 */
export default function HelpUs() {
  const gate = useAuthGate()
  const { ask: wanted } = useLocalSearchParams<{ ask?: string }>()
  const q = useAsks()
  const [after, setAfter] = useState<After | null>(null)
  if (gate) return gate
  const items = q.data?.items ?? []
  const one = items.find((a) => a.key === wanted)
  if (one?.do.type === 'approve') return <Approve key={one.key} ask={one} after={after} onDone={setAfter} rest={items.length - 1} />
  if (one) return <One key={one.key} ask={one} rest={items.length - 1} onDone={setAfter} />
  // The question they came for is answered: what follows from it is the page, and nothing else is asked at once.
  if (wanted && after)
    return (
      <Screen deep top={<People />} title={typeof after === 'string' ? after : 'Put away.'} lead={typeof after === 'string' ? undefined : <AfterSaid after={after} onBack={() => setAfter(null)} />}>
        <Button label="Back to Home" variant="secondary" onPress={() => router.navigate('/home')} style={{ alignSelf: 'flex-start' }} />
        <Rest n={items.length} />
      </Screen>
    )
  return <All q={q} items={items} after={after} onDone={setAfter} onClear={() => setAfter(null)} />
}

/** The way to the others. */
const Rest = ({ n }: { n: number }) => (n ? <Link label={restSaid(n, true)} onPress={() => router.setParams({ ask: undefined })} /> : null)

/** One question as the whole page. Its pages come before its answers: beside them on a wide screen, over them on a phone. */
function One({ ask, rest, onDone }: { ask: Ask; rest: number; onDone: (next: After) => void }) {
  const { wide } = useLayout()
  const pages = ask.pages.length ? <Pages ask={ask} /> : null
  return (
    <Screen deep top={<People />} title={ask.title} lead={ask.why} ink={wide ? pages : undefined} inkLabel="The pages this is about">
      {wide || !pages ? null : <OnInk>{pages}</OnInk>}
      <Question ask={ask} pages bare onDone={onDone} />
      <Rest n={rest} />
    </Screen>
  )
}

function All({ q, items, after, onDone, onClear }: { q: ReturnType<typeof useAsks>; items: readonly Ask[]; after: After | null; onDone: (next: After) => void; onClear: () => void }) {
  const { wide } = useLayout()
  const [picked, setPicked] = useState<string | null>(null)
  // One is open at a time, the strongest first, so that one thing is asked and not five.
  const open = items.some((a) => a.key === picked) ? picked : (items[0]?.key ?? null)
  const shown = items.find((a) => a.key === open && a.do.type === 'pages')
  const narrow = q.data?.narrow
  return (
    <Screen
      deep
      top={<People />}
      title={q.isPending ? 'One moment.' : asksSaid(items)}
      lead={items.length && !items.some((a) => a.rank === 1) ? `None of this is needed. We go on either way.${narrow ? ` ${narrow}` : ''}` : q.data && !items.length ? 'We ask here when something would make a difference, and only then.' : undefined}
      onRefresh={() => q.refetch()}
      ink={shown && wide ? <Pages key={shown.key} ask={shown} /> : undefined}
      inkKey={shown?.key}
      inkLabel="The pages this is about"
    >
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt || undefined} onRetry={() => void q.refetch()} /> : null}
      {after ? <AfterSaid after={after} onBack={onClear} /> : null}
      <View style={{ gap: wide ? 20 : 16 }}>
        {items.map((a) => (
          <Item key={a.key} ask={a} open={a.key === open} beside={wide && a === shown} onOpen={() => setPicked(a.key)} onDone={onDone} />
        ))}
      </View>
      {q.data?.put.length ? <PutAway put={q.data.put} onBack={onClear} /> : null}
    </Screen>
  )
}

/** The questions somebody put away, and the way back for each, also for those they never wanted to see again. */
function PutAway({ put, onBack }: { put: AsksView['put']; onBack: () => void }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const back = useMutation({ mutationFn: (key: string) => api.recallAsk(key), onSuccess: (next) => (qc.setQueryData<AsksView>(queryKeys.asks, next), onBack()) })
  return (
    <View>
      <Link role="button" quiet label={`${Num(put.length)} put away`} expanded={open} onPress={() => setOpen(!open)} />
      {open ? (
        <View style={{ gap: 14, marginTop: 6 }}>
          {put.map((p) => (
            <View key={p.key}>
              <Text>{p.title}</Text>
              <Text variant="small" tone="muted">
                {p.ever ? 'Put away for good.' : 'It comes back after a month.'}
              </Text>
              <Link role="button" label="Ask me again" says={`Ask me again: ${p.title}`} busy={back.isPending && back.variables === p.key} onPress={() => back.mutate(p.key)} style={{ marginTop: -6 }} />
            </View>
          ))}
          <Wrong error={back.error} />
        </View>
      ) : null}
    </View>
  )
}

/** One of several: its title and why, and opened its answers. Those about pages stand there only while its pages do: beside it, or opened right over them. */
function Item({ ask, open: on, beside, onOpen, onDone }: { ask: Ask; open: boolean; beside: boolean; onOpen: () => void; onDone: (next: After) => void }) {
  const [open, setOpen] = useState(false)
  const { wide } = useLayout()
  if (!on)
    return (
      <Pressable role="button" aria-expanded={false} accessibilityLabel={`${ask.title} ${ask.why}`} onPress={onOpen}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <View style={{ flexDirection: 'row', columnGap: 16, paddingVertical: 4 }}>
            <View style={{ flex: 1, gap: 3 }}>
              <Text variant="item" style={{ textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
                {ask.title}
              </Text>
              <Text variant="small" tone="muted">
                {ask.why}
              </Text>
            </View>
            <Opens />
          </View>
        )}
      </Pressable>
    )
  // Each page that waits for a yes is shown by itself (Approve): never here.
  const about = ask.do.type === 'pages'
  if (!about || beside || !open)
    return (
      <View style={{ marginBottom: wide ? 20 : 16 }}>
        <Question ask={ask} pages={beside || (!about && ask.do.type !== 'approve')} onLook={about ? () => setOpen(true) : undefined} onDone={onDone} />
      </View>
    )
  return (
    <View style={{ gap: 18 }}>
      <View style={{ gap: 4 }}>
        <Text variant="heading" aria-level={2}>
          {ask.title}
        </Text>
        <Text tone="muted">{ask.why}</Text>
      </View>
      <InPage>
        <Pages ask={ask} />
      </InPage>
      <Question ask={ask} pages bare onDone={onDone} />
      <Link role="button" quiet label="Hide the pages" onPress={() => setOpen(false)} style={{ marginTop: -12 }} />
    </View>
  )
}

function InPage({ children }: { children: ReactNode }) {
  const { wide } = useLayout()
  return wide ? <Panel style={{ padding: margin.phone, paddingBottom: 26, borderRadius: 4 }}>{children}</Panel> : <OnInk>{children}</OnInk>
}

function Pages({ ask }: { ask: Ask }) {
  const name = useDependentName()
  return (
    <View style={{ gap: 22 }}>
      <View style={{ marginBottom: -8 }}>
        <Cap title={ask.pages.length === 1 ? ask.pages[0]!.site : listed(ask.pages.slice(0, 3).map((p) => p.site))}>{ask.marks.length ? `Marked: what you have not told us about.` : 'This is what we saw there.'}</Cap>
      </View>
      {ask.pages.map((p) => (
        <PageSheet key={p.listingId} page={p} marks={ask.marks} you={name} />
      ))}
    </View>
  )
}

/**
 * Pages that wait for a yes, one after the other. All of them can be answered at once only when each has been on screen: a yes is never
 * taken for a page nobody has seen. The button names its site, and with every page the screen starts again at that page.
 */
function Approve({ ask, after, onDone, rest }: { ask: Ask; after: After | null; onDone: (next: After) => void; rest: number }) {
  const { wide } = useLayout()
  const refresh = useRefresh()
  const name = useDependentName()
  const [at, setAt] = useState(0)
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set())
  const box = useOutbox()
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const head = useRef<ComponentRef<typeof RNText>>(null)
  const n = ask.pages.length
  const i = Math.min(at, n - 1)
  const page = ask.pages[i]!
  // Another page stands there: from its top, and that is where a keyboard and a screen reader go on.
  const before = useRef(page.listingId)
  useEffect(() => {
    if (before.current === page.listingId) return
    before.current = page.listingId
    scroll.current?.scrollTo({ y: 0, animated: false })
    if (NATIVE) {
      if (head.current) AccessibilityInfo.sendAccessibilityEvent(head.current, 'focus')
    } else (head.current as unknown as HTMLElement | null)?.focus?.({ preventScroll: true })
  }, [page.listingId])
  const answer = useMutation({
    mutationFn: ({ id, yes }: { id: string; yes: boolean; site: string }) => outbox.hold(`listing-${id}`, yes ? 'yes' : 'no', () => api.confirmListing(id, yes)),
    onSuccess: async (_r, { yes, site }) => {
      haptics.success()
      onDone(yes ? `We ask ${site} to take it down.` : `We leave the page on ${site} alone and erase what we kept of it.`)
      await refresh()
    },
  })
  const all = useMutation({
    mutationFn: async () => {
      for (const p of ask.pages) await api.confirmListing(p.listingId, true)
    },
    onSuccess: () => {
      haptics.success()
      onDone(`We ask for all ${num(n)} pages to be taken down.`)
    },
    onSettled: () => void refresh(),
  })
  const busy = answer.isPending || all.isPending
  const held = box.answers.get(`listing-${page.listingId}`)
  const whole = n > 1 && ask.pages.every((p) => seen.has(p.listingId))
  const sheet = (
    <View key={page.listingId}>
      <Text ref={head} tabIndex={-1} variant="heading" aria-level={2} style={{ marginBottom: 16 }}>
        {`${page.site}${n > 1 ? `, page ${i + 1} of ${n}` : ''}`}
      </Text>
      <Seen onSeen={() => setSeen((s) => new Set([...s, page.listingId]))}>
        <PageSheet page={page} marks={ask.marks} you={name} more={n - i > 2 ? 2 : n - i > 1 ? 1 : 0} />
      </Seen>
    </View>
  )
  const answers = (
    <View style={{ gap: 14 }}>
      {NATIVE && held ? (
        <Answered id={`listing-${page.listingId}`} answer={held} words={held === 'yes' ? `We ask ${page.site} to take it down.` : `Not ${name ?? 'you'}.`} />
      ) : (
        <Actions>
          <Button label={`Take down ${page.site}`} loading={answer.isPending && answer.variables.yes} disabled={busy} onPress={() => answer.mutate({ id: page.listingId, yes: true, site: page.site })} />
          <Button label={`Not ${name ?? 'me'}`} hint={`The page on ${page.site}`} variant="secondary" loading={answer.isPending && !answer.variables.yes} disabled={busy} onPress={() => answer.mutate({ id: page.listingId, yes: false, site: page.site })} />
        </Actions>
      )}
      {n > 1 ? (
        <Actions>
          {i < n - 1 ? <Link role="button" label="Next page" onPress={() => setAt(i + 1)} /> : null}
          {i > 0 ? <Link role="button" label="The one before" onPress={() => setAt(i - 1)} /> : null}
        </Actions>
      ) : null}
      {whole ? <Button label={`Take all ${num(n)} down`} variant="secondary" loading={all.isPending} disabled={busy} onPress={() => all.mutate()} style={{ alignSelf: 'flex-start' }} /> : null}
      <Text variant="small" tone="muted">
        {`${ask.effect}${n > 1 && !whole ? ` Once you have seen all ${num(n)}, you can take them down together.` : ''}`}
      </Text>
      <Wrong error={answer.error ?? all.error} otherwise="Could not send your answer. Try again." />
    </View>
  )
  // On a phone the page comes first and its answers right under it. Another page is another thing to answer, so nothing is left where it was.
  return (
    <Screen deep scrollRef={scroll} inkKey={page.listingId} top={<People />} title={ask.title} lead={typeof after === 'string' ? after : 'We ask you before each removal.'} ink={wide ? sheet : <View style={{ gap: 18 }}>{sheet}{answers}</View>} inkLabel="The page this is about">
      {wide ? answers : null}
      {wide ? <Rest n={rest} /> : null}
    </Screen>
  )
}
