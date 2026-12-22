import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { usePeopleSearch } from '../api'
import { haptics } from '../lib/haptics'
import { relative } from '../lib/format'
import { useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
import { Text } from './Text'
import { Card } from './ui'

/** The dashboard's summary of the people-search scan; opens the full report. */
export function PeopleSearchCard() {
  const { c } = useTheme()
  const q = usePeopleSearch()
  const d = q.data
  if (!d) return null
  const running = d.scan?.status === 'running'
  const line = running
    ? `Searching ${d.scan!.sitesSearched} of ${d.scan!.sitesTotal} sites…`
    : !d.scan
      ? 'Your agent will search the top people-search sites for you.'
      : d.totals.found + d.totals.possible === 0
        ? `Not found on ${d.totals.notFound} sites.${d.nextScanAt ? ' A new scan runs every month.' : ''}`
        : `Found on ${d.totals.found} site${d.totals.found === 1 ? '' : 's'}${d.totals.possible ? `, maybe on ${d.totals.possible} more` : ''}. Last scan ${relative(d.scan.finishedAt ?? d.scan.startedAt)}.`
  return (
    <Pressable
      role="link"
      accessibilityLabel={`People-search scan. ${line}`}
      onPress={() => {
        haptics.select()
        router.push('/people-search')
      }}
    >
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.lg, backgroundColor: pressed || hovered ? c.sunken : c.surface }}>
          <Ionicons name="search-circle-outline" size={32} color={c.brand} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text variant="bodyStrong">People-search sites</Text>
            <Text variant="callout" tone="muted">
              {line}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={c.faint} />
        </Card>
      )}
    </Pressable>
  )
}
