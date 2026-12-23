import { useEffect, useMemo, useState } from 'react'
import { FlatList, Pressable, RefreshControl, TextInput, View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Group } from '@sepia/contracts'
import { useDashboard } from '../../src/api'
import { RequestRowItem } from '../../src/components/dashboard'
import { Text } from '../../src/components/Text'
import { Dot, ErrorState, Loading, NO_OUTLINE } from '../../src/components/ui'
import { Sepia } from '../../src/guide/Sepia'
import { GROUPS } from '../../src/lib/format'
import { byInterest, requestsLine } from '../../src/lib/words'
import { haptics } from '../../src/lib/haptics'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { fonts, maxContentWidth, radius, space, type } from '../../src/theme/tokens'

type Filter = Group | 'all' | 'overdue'

export default function Requests() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{ filter?: string }>()
  const q = useDashboard()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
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
    return rows.filter(
      (r) =>
        (filter === 'all' || (filter === 'overdue' ? r.overdue : r.group === filter)) &&
        (!s || r.broker.toLowerCase().includes(s) || r.site.toLowerCase().includes(s) || r.ref.includes(s) || r.label.toLowerCase().includes(s)),
    )
  }, [rows, filter, query])

  if (q.isPending) return <Loading label="Loading requests" />

  const chips: { id: Filter; label: string; count: number; group?: Group }[] = [
    { id: 'all', label: 'All', count: rows.length },
    ...GROUPS.filter((g) => counts[g.id]).map((g) => ({ id: g.id as Filter, label: g.label, count: counts[g.id] ?? 0, group: g.id })),
    ...(overdue ? [{ id: 'overdue' as Filter, label: 'Overdue', count: overdue, group: 'stuck' as Group }] : []),
  ]

  const header = (
    <View style={{ gap: space.xl, paddingBottom: space.md }}>
      <View style={{ gap: space.sm }}>
        <Text variant={wide ? 'display' : 'title'}>Requests</Text>
        <Text tone="muted">{rows.length ? `${requestsLine(rows)}.` : 'No companies yet. The list is written when you set up removal.'}</Text>
      </View>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {rows.length ? (
        <View style={{ gap: space.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: focused ? 2 : 1, borderColor: focused ? c.ink : c.lineStrong, borderRadius: radius.md, paddingLeft: focused ? space.lg - 1 : space.lg, minHeight: 52 }}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder="Search brokers, sites or references"
              placeholderTextColor={c.faint}
              accessibilityLabel="Search requests"
              autoCapitalize="none"
              autoCorrect={false}
              style={[type.body, { flex: 1, minWidth: 0, color: c.ink, fontFamily: fonts.regular, fontWeight: 'normal', minHeight: 48 }, NO_OUTLINE]}
            />
            {query ? (
              <Pressable onPress={() => setQuery('')} accessibilityLabel="Clear search" role="button" style={{ minHeight: 48, paddingHorizontal: space.lg, justifyContent: 'center' }}>
                <Text variant="micro">Clear</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }} role="tablist" accessibilityLabel="Filter by status">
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
                  style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 44, borderRadius: radius.sm, backgroundColor: on ? c.ink : hovered ? c.sunken2 : c.sunken })}
                >
                  {chip.group && !on ? <Dot group={chip.group} /> : null}
                  <Text variant="micro" color={on ? c.bg : c.ink}>
                    {chip.label}{' '}
                    <Text variant="micro" color={on ? c.bg : c.muted}>
                      {chip.count}
                    </Text>
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>
      ) : null}
      {shown.length ? <View style={{ height: 1, marginBottom: -space.md, backgroundColor: c.line }} /> : null}
    </View>
  )

  return (
    <FlatList
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingTop: insets.top + (wide ? space.xxxl : space.xl), paddingBottom: insets.bottom + space.xxxl, paddingHorizontal: wide ? space.xxxl : space.lg, width: '100%', maxWidth: maxContentWidth + space.xxxl * 2, alignSelf: 'center' }}
      data={shown}
      keyExtractor={(r) => r.ref}
      ListHeaderComponent={header}
      keyboardShouldPersistTaps="handled"
      renderItem={({ item }) => <RequestRowItem row={item} />}
      ListEmptyComponent={
        rows.length ? (
          <Text tone="muted">{query ? `Nothing on the list matches “${query.trim()}”.` : 'Nothing here right now.'}</Text>
        ) : (
          <Sepia pose="writing" size={96} />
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
}
