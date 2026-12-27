import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { FlatList, Pressable, RefreshControl, ScrollView, View } from 'react-native'
import { useLocalSearchParams, useScrollToTop } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Group } from '@sepia/contracts'
import { useDashboard, type RequestRow } from '../../src/api'
import { Empty } from '../../src/components/Empty'
import { RequestRowItem } from '../../src/components/dashboard'
import { keyboardScroll, PAST_TITLE } from '../../src/components/KeyboardSafe'
import { TopLine, usePageEdge } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { ErrorState, inputType, Loading, NO_OUTLINE } from '../../src/components/ui'
import { GROUPS } from '../../src/lib/format'
import { byInterest, requestsLine } from '../../src/lib/words'
import { haptics } from '../../src/lib/haptics'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { NATIVE } from '../../src/lib/platform'
import { fonts, maxContentWidth, radius, space } from '../../src/theme/tokens'
import { Input } from '../../src/components/Input'
import { MARK_LABEL, markOfFilter, markOfRow, type MarkFilter } from '../../src/updates/words'

type Filter = Group | 'all' | 'overdue' | MarkFilter

const rowKey = (r: RequestRow) => r.ref
const renderRow = ({ item }: { item: RequestRow }) => <RequestRowItem row={item} />

export default function Requests() {
  const { c } = useTheme()
  const { wide, phone } = useLayout()
  const insets = useSafeAreaInsets()
  const edge = usePageEdge()
  const params = useLocalSearchParams<{ filter?: string }>()
  const q = useDashboard()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const list = useRef<FlatList<RequestRow>>(null)
  useScrollToTop(list)
  const [past, setPast] = useState(false)
  useEffect(() => {
    if (params.filter) setFilter(params.filter as Filter)
  }, [params.filter])

  const rows = useMemo(() => byInterest(q.data?.requests ?? []), [q.data?.requests])
  const counts = useMemo(() => {
    const out: Partial<Record<Group, number>> = {}
    for (const r of rows) out[r.group] = (out[r.group] ?? 0) + 1
    return out
  }, [rows])
  const overdue = rows.filter((r) => r.overdue).length
  const shown = useMemo(() => {
    const s = query.trim().toLowerCase()
    const mark = markOfFilter(filter)
    return rows.filter(
      (r) =>
        (filter === 'all' || (mark ? markOfRow(r) === mark : filter === 'overdue' ? r.overdue : r.group === filter)) &&
        (!s || r.broker.toLowerCase().includes(s) || r.site.toLowerCase().includes(s) || r.ref.includes(s) || r.label.toLowerCase().includes(s)),
    )
  }, [rows, filter, query])

  if (q.isPending) return <Loading label="Loading requests" />

  const mark = markOfFilter(filter)
  const chips: { id: Filter; label: string; count: number }[] = [
    // Opened from a number on the progress page: that group, as it was counted there.
    ...(mark ? [{ id: filter, label: MARK_LABEL[mark], count: rows.filter((r) => markOfRow(r) === mark).length }] : []),
    { id: 'all', label: 'All', count: rows.length },
    ...GROUPS.filter((g) => counts[g.id]).map((g) => ({ id: g.id as Filter, label: g.label, count: counts[g.id] ?? 0 })),
    ...(overdue ? [{ id: 'overdue' as Filter, label: 'Overdue', count: overdue }] : []),
  ]

  const header = (
    <View style={{ gap: space.xl, paddingBottom: space.md }}>
      <View style={{ gap: space.sm }}>
        <Text variant={wide ? 'display' : 'title'}>Requests</Text>
        {rows.length ? <Text tone="muted">{requestsLine(rows)}.</Text> : null}
      </View>
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
      {rows.length ? (
        <View style={{ gap: space.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: focused ? 2 : 1, borderColor: focused ? c.brand : c.lineStrong, borderRadius: radius.md, paddingLeft: focused ? space.lg - 1 : space.lg, minHeight: 52 }}>
            <Input
              value={query}
              onChangeText={setQuery}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder="Search brokers, sites or references"
              placeholderTextColor={c.faint}
              accessibilityLabel="Search requests"
              autoCapitalize="none"
              autoCorrect={false}
              style={[inputType, { flex: 1, minWidth: 0, color: c.ink, fontFamily: fonts.regular, fontWeight: 'normal', minHeight: 48 }, NO_OUTLINE]}
            />
            {query ? (
              <Pressable onPress={() => setQuery('')} accessibilityLabel="Clear search" role="button" style={{ minHeight: 48, paddingHorizontal: space.lg, justifyContent: 'center' }}>
                <Text variant="micro">Clear</Text>
              </Pressable>
            ) : null}
          </View>
          <Filters strip={phone} at={chips.findIndex((x) => x.id === filter)}>
            {chips.map((chip) => {
              const on = filter === chip.id
              return (
                <Pressable
                  key={chip.id}
                  role="tab"
                  aria-selected={on}
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${chip.label}, ${chip.count}`}
                  onPress={() => {
                    haptics.select()
                    setFilter(chip.id)
                  }}
                  style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 44, borderRadius: radius.sm, backgroundColor: on ? c.ink : hovered ? c.sunken : 'transparent' })}
                >
                  <Text variant="micro" color={on ? c.bg : c.ink}>
                    {chip.label}{' '}
                    <Text variant="micro" color={on ? c.bg : c.muted}>
                      {chip.count}
                    </Text>
                  </Text>
                </Pressable>
              )
            })}
          </Filters>
        </View>
      ) : null}
      {shown.length ? <View style={{ height: 1, marginBottom: -space.md, backgroundColor: c.line }} /> : null}
    </View>
  )

  const page = (
    <FlatList
      ref={list}
      onScroll={NATIVE ? (e) => setPast(e.nativeEvent.contentOffset.y > PAST_TITLE) : undefined}
      scrollEventThrottle={16}
      // A screen's worth of lines at first and a few screens around what is shown: the whole registry scrolls without gaps.
      {...(NATIVE ? { initialNumToRender: 12, maxToRenderPerBatch: 16, windowSize: 11 } : null)}
      style={{ flex: 1, backgroundColor: c.bg, marginTop: NATIVE ? 0 : insets.top }}
      contentContainerStyle={{ paddingTop: wide ? space.xxxl : NATIVE ? space.lg : space.xl, paddingBottom: insets.bottom + space.xxxl, paddingHorizontal: wide ? space.xxxl : space.lg, width: '100%', maxWidth: maxContentWidth + (wide ? space.xxxl : space.lg) * 2, ...edge }}
      data={shown}
      keyExtractor={rowKey}
      ListHeaderComponent={header}
      {...keyboardScroll}
      renderItem={renderRow}
      ListEmptyComponent={
        rows.length ? (
          <Text tone="muted">{query ? `Nothing on the list matches “${query.trim()}”.` : 'Nothing here right now.'}</Text>
        ) : (
          <Empty pose="writing">No companies yet. The list is written when you set up removal.</Empty>
        )
      }
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={c.brand}
          onRefresh={async () => {
            setRefreshing(true)
            await q.refetch()
            setRefreshing(false)
          }}
        />
      }
    />
  )
  if (!NATIVE) return page
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
      <TopLine show={past} />
      {page}
    </View>
  )
}

/** The filters: in as many lines as they need, or on a phone in one that slides, so the list starts on the first screen. */
function Filters({ strip, at, children }: { strip: boolean; /** The one that is on: slid into sight, also when Home chose it. */ at: number; children: ReactNode[] }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const starts = useRef<number[]>([])
  const show = (animated: boolean) => scroll.current?.scrollTo({ x: Math.max(0, (starts.current[at] ?? 0) - 48), animated })
  useEffect(() => show(true), [at])
  if (!strip) {
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 2 }} role="tablist" accessibilityLabel="Filter by status">
        {children}
      </View>
    )
  }
  return (
    <ScrollView ref={scroll} horizontal onContentSizeChange={() => show(false)} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ marginHorizontal: -space.lg }} contentContainerStyle={{ paddingHorizontal: space.lg, columnGap: 2 }} role="tablist" accessibilityLabel="Filter by status">
      {children.map((chip, i) => (
        <View key={i} onLayout={(e) => (starts.current[i] = e.nativeEvent.layout.x)}>
          {chip}
        </View>
      ))}
    </ScrollView>
  )
}
