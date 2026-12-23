import { useEffect, useMemo, useState } from 'react'
import { FlatList, Pressable, RefreshControl, TextInput, View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Ionicons from '@expo/vector-icons/Ionicons'
import type { Group } from '@sepia/contracts'
import { useDashboard } from '../../src/api'
import { RequestRowItem } from '../../src/components/dashboard'
import { Text } from '../../src/components/Text'
import { Dot, ErrorState, Loading } from '../../src/components/ui'
import { GROUPS } from '../../src/lib/format'
import { byInterest, requestsLine } from '../../src/lib/words'
import { haptics } from '../../src/lib/haptics'
import { useLayout, useTheme } from '../../src/theme/ThemeProvider'
import { maxContentWidth, radius, space, type } from '../../src/theme/tokens'

type Filter = Group | 'all' | 'overdue'

export default function Requests() {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{ filter?: string }>()
  const q = useDashboard()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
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
    <View style={{ gap: space.lg, paddingBottom: space.md }}>
      <View>
        <Text variant="title">Requests</Text>
        <Text tone="muted">{requestsLine(rows)}</Text>
      </View>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: 46 }}>
        <Ionicons name="search" size={18} color={c.faint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search brokers, sites or references"
          placeholderTextColor={c.faint}
          accessibilityLabel="Search requests"
          autoCapitalize="none"
          autoCorrect={false}
          style={[type.body, { flex: 1, color: c.ink, minHeight: 44 }]}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} accessibilityLabel="Clear search" role="button" hitSlop={10}>
            <Ionicons name="close-circle" size={18} color={c.faint} />
          </Pressable>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }} role="tablist" accessibilityLabel="Filter by status">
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
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, minHeight: 34, borderRadius: radius.sm, backgroundColor: on ? c.ink : c.surface, borderWidth: 1, borderColor: on ? c.ink : c.line }}
            >
              {chip.group ? <Dot group={chip.group} size={7} /> : null}
              <Text variant="caption" color={on ? c.bg : c.muted} style={{ fontWeight: '600' }}>
                {chip.label} {chip.count}
              </Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )

  return (
    <FlatList
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingTop: insets.top + (wide ? space.xxl : space.lg), paddingBottom: insets.bottom + space.xxxl, paddingHorizontal: wide ? space.xxl : space.lg, width: '100%', maxWidth: maxContentWidth + space.xxl * 2, alignSelf: 'center' }}
      data={shown}
      keyExtractor={(r) => r.ref}
      ListHeaderComponent={header}
      keyboardShouldPersistTaps="handled"
      renderItem={({ item, index }) => (
        <View
          style={{
            backgroundColor: c.surface,
            borderColor: c.line,
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderTopWidth: index === 0 ? 1 : 0,
            borderBottomWidth: 1,
            borderTopLeftRadius: index === 0 ? radius.lg : 0,
            borderTopRightRadius: index === 0 ? radius.lg : 0,
            borderBottomLeftRadius: index === shown.length - 1 ? radius.lg : 0,
            borderBottomRightRadius: index === shown.length - 1 ? radius.lg : 0,
            overflow: 'hidden',
          }}
        >
          <RequestRowItem row={item} />
        </View>
      )}
      ListEmptyComponent={
        <View style={{ padding: space.xxl, alignItems: 'center' }}>
          <Text tone="muted">Nothing matches.</Text>
        </View>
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
