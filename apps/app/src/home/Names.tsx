import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import type { PeopleSearchReport } from '@sepia/contracts'
import { Text } from '../components/Text'
import { Link, underline } from '../components/ui'
import type { NameGroup, SiteName } from '../lib/home'
import { num } from '../lib/say'
import { NATIVE } from '../lib/platform'
import { useLayout, useTheme } from '../theme/ThemeProvider'

/** Shown of one group before "and 5 more". */
const MOST = 8

/** Words that wrap like a sentence, and are still pressed and focused one by one. */
function Words({ children }: { children: ReactNode }) {
  const { large } = useLayout()
  return <View style={{ flexDirection: large ? 'column' : 'row', flexWrap: 'wrap' }}>{children}</View>
}

/** One name. Gone ones are struck and stand after the word "Gone", so neither the line nor the colour says it alone. */
function Name({ name, end, says, gone, struck = gone, found, onPress }: { name: string; /** The comma or full stop after it. */ end: string; says: string; gone?: boolean; struck?: boolean; /** Just found, while a search runs. */ found?: boolean; onPress: () => void }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const size = found === undefined ? undefined : wide ? { fontSize: 17, lineHeight: 29 } : { fontSize: 16, lineHeight: 27 }
  return (
    <View style={{ flexDirection: 'row', marginRight: 6, maxWidth: '100%' }}>
      <Pressable role="link" accessibilityLabel={says} onPress={onPress} hitSlop={{ top: 8, bottom: 8 }} style={{ flexShrink: 1 }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <Text
            variant="lead"
            tone={gone ? 'muted' : 'ink'}
            style={[
              size,
              struck
                ? { textDecorationLine: 'line-through', ...(NATIVE ? null : ({ textDecorationColor: c.brand, textDecorationThickness: 1.5 } as object)) }
                : found
                  ? { textDecorationLine: 'underline', ...(NATIVE ? null : ({ textDecorationColor: c.brand, textDecorationThickness: 2, textUnderlineOffset: 4 } as object)) }
                  : underline(c, pressed || !!hovered),
            ]}
          >
            {name}
          </Text>
        )}
      </Pressable>
      <Text variant="lead" tone="muted" style={size} aria-hidden>
        {end}
      </Text>
    </View>
  )
}

const called = (n: SiteName) => (n.pages > 1 ? `${n.name} (${num(n.pages)} pages)` : n.name)

/** The sites under the sentence, in groups with a word in front. Each opens what we have about it. */
export function Names({ groups: now, behind = [], searchId }: { groups: readonly NameGroup[]; /** The others, on a day when something else comes first. */ behind?: readonly NameGroup[]; /** Where a page stands that nobody was asked about. */ searchId: string | null }) {
  const { wide } = useLayout()
  const [all, setAll] = useState(false)
  if (!now.length && !behind.length) return null
  const groups = all ? [...now, ...behind] : now
  const total = [...now, ...behind].reduce((n, g) => n + g.names.length, 0)
  // Struck, a name stands apart from those that are still up. Where every one is gone, nothing has to stand apart.
  const strike = [...now, ...behind].some((g) => g.id !== 'gone')
  const open = (g: NameGroup, n: SiteName) =>
    router.push(g.id === 'yes' ? '/help-us' : g.id === 'plain' && searchId ? { pathname: '/search/[id]', params: { id: searchId, site: n.siteId } } : { pathname: '/removal/[listingId]', params: { listingId: n.listingId } })
  return (
    <View style={{ marginTop: wide ? 10 : 6, gap: 8 }}>
      {groups.map((g) => {
        const shown = g.names.length > MOST + 1 ? g.names.slice(0, MOST) : g.names
        const more = g.names.length - shown.length
        return (
          <Words key={g.id}>
            {g.word ? (
              <Text variant="lead" tone="muted" style={{ marginRight: 6 }}>
                {g.word}
              </Text>
            ) : null}
            {shown.map((n, i) => (
              <Name key={n.siteId} name={called(n)} end={i < shown.length - 1 || more ? ',' : '.'} gone={g.id === 'gone'} struck={g.id === 'gone' && strike} says={`${called(n)}${g.word ? `, ${g.word.replace(':', '').toLowerCase()}` : ''}`} onPress={() => open(g, n)} />
            ))}
            {more ? <Name name={`and ${more} more`} end="." says={`${more} more sites`} onPress={() => router.push({ pathname: '/reports', params: { show: 'sites' } })} /> : null}
          </Words>
        )
      })}
      {behind.length && !all ? <Link role="button" label={total === 1 ? 'See the site' : `See all ${num(total)} sites`} onPress={() => setAll(true)} /> : null}
    </View>
  )
}

/**
 * While a search runs, every site stands there and moves on: the list is the progress bar. Each group has its word in front, so neither a
 * shade nor a line says it alone.
 */
export function Roll({ report: d, name }: { report: PeopleSearchReport; name: string | null }) {
  const { wide } = useLayout()
  const you = name ?? 'you'
  const size = wide ? { fontSize: 17, lineHeight: 29 } : { fontSize: 16, lineHeight: 27 }
  const surely = (s: PeopleSearchReport['sites'][number]) => s.listings.some((l) => l.status !== 'rejected' && (l.verdict === 'match' || l.status !== 'found'))
  const found = d.sites.filter((s) => s.status === 'found' || s.status === 'possible')
  const groups = [
    { word: `Shows ${you}:`, sites: found.filter(surely), open: true },
    { word: `May show ${you}:`, sites: found.filter((s) => !surely(s)), open: true },
    { word: 'Searched:', sites: d.sites.filter((s) => !found.includes(s) && s.status !== 'pending'), open: false },
    { word: 'Not yet:', sites: d.sites.filter((s) => s.status === 'pending'), open: false },
  ].filter((g) => g.sites.length)
  return (
    <View style={{ marginTop: wide ? 10 : 6, gap: 8 }}>
      {groups.map((g) => (
        <Words key={g.word}>
          <Text tone="muted" style={[size, { marginRight: 6 }]}>
            {g.word}
          </Text>
          {g.sites.map((s, i) => {
            const end = i < g.sites.length - 1 ? ',' : '.'
            if (g.open) return <Name key={s.siteId} name={s.name} end={end} found says={`${s.name}, ${g.word.replace(':', '').toLowerCase()}`} onPress={() => router.push({ pathname: '/search/[id]', params: { id: d.scan!.id, site: s.siteId } })} />
            return (
              <Text key={s.siteId} tone={s.status === 'pending' ? 'faint' : 'ink'} style={[size, { marginRight: 6 }]}>
                {s.name}
                {end}
              </Text>
            )
          })}
        </Words>
      ))}
    </View>
  )
}
