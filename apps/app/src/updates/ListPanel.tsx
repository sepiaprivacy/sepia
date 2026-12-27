import { memo, useDeferredValue, useMemo, useState, type ReactNode } from 'react'
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native'
import { router } from 'expo-router'
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'
import { listGlobe, TONES } from '@sepia/brand'
import type { PageMarks } from '@sepia/contracts'
import { Text } from '../components/Text'
import { nf } from '../lib/format'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { night, radius, space } from '../theme/tokens'
import { markFilter } from './words'

// The list as a drawing: the same globe the emails carry (packages/brand list-globe.ts), from the numbers of now.

const SIZE = 1500

/** One word for each company and a ring for people-search pages. Decoration: the key beside it says the same in numbers. */
export const ListGlobe = memo(function ListGlobe({ marks }: { marks: PageMarks }) {
  const { open, struck, gone, faint, pagesUp, pagesGone } = marks
  const still = useReducedMotion()
  // Worked out after the page itself has been drawn: on a phone it takes a moment.
  const [ready, setReady] = useState(false)
  const now = useDeferredValue(ready)
  const drawing = useMemo(() => (now ? listGlobe({ open, struck, gone, faint, pagesUp, pagesGone }, SIZE, true) : null), [now, open, struck, gone, faint, pagesUp, pagesGone])
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={() => setReady(true)} style={{ width: '100%', aspectRatio: 1, pointerEvents: 'none' }}>
      {drawing ? (
        <Animated.View entering={still ? undefined : FadeIn.duration(500)} style={{ flex: 1 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${SIZE} ${SIZE}`}>
            {drawing.inks.map((ink, i) => (
              <Path key={i} d={ink.d} fill={TONES[ink.tone]} fillOpacity={ink.opacity} />
            ))}
          </Svg>
        </Animated.View>
      ) : null}
    </View>
  )
})

/** The site's ink field: from edge to edge on a phone, a panel of its own on a wide screen. */
export function InkPanel({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { wide } = useLayout()
  return (
    <PaletteOverride palette={night}>
      <View style={[{ backgroundColor: night.bg, padding: wide ? space.xl : space.lg, paddingBottom: space.xl, marginHorizontal: wide ? 0 : -space.lg, borderRadius: wide ? radius.lg : 0, borderWidth: 1, borderColor: night.line, borderLeftWidth: wide ? 1 : 0, borderRightWidth: wide ? 1 : 0 }, style]}>{children}</View>
    </PaletteOverride>
  )
}

function KeyRow({ sample, text, n, first, onPress }: { sample: ReactNode; text: string; n: string; first: boolean; onPress?: () => void }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const body = (hot: boolean) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44, paddingVertical: space.sm, borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
      {large ? null : (
        <View aria-hidden style={{ width: 44 }}>
          {sample}
        </View>
      )}
      <Text variant="mono" tone="muted" style={{ flex: 1, textDecorationLine: hot ? 'underline' : 'none' }}>
        {text}
      </Text>
      <Text variant="mono">{n}</Text>
    </View>
  )
  if (!onPress) return body(false)
  return (
    <Pressable role="link" accessibilityLabel={`${n} ${text}. See them`} onPress={onPress}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => body(pressed || !!hovered)}
    </Pressable>
  )
}

function Dots() {
  const { c } = useTheme()
  return (
    <View style={{ width: 32, flexDirection: 'row', justifyContent: 'space-between' }}>
      {[0, 1, 2, 3].map((i) => (
        <View key={i} style={{ width: 3, height: 3, backgroundColor: c.muted }} />
      ))}
    </View>
  )
}

/** What each kind of mark is and how many there are. Each line opens the companies behind it. */
export function MarksKey({ marks: m, whom = 'you', links = true }: { marks: PageMarks; whom?: string; links?: boolean }) {
  const { c } = useTheme()
  const pages = m.pagesUp + m.pagesGone
  const go = (mark: 'open' | 'struck' | 'gone' | 'faint') => (links ? () => router.push({ pathname: '/requests', params: { filter: markFilter(mark) } }) : undefined)
  const pagesLink = links ? () => router.push('/people-search') : undefined
  const rows = [
    m.open ? { id: 'open', sample: <Text variant="mono">NAME</Text>, text: 'not written to yet', n: nf(m.open), onPress: go('open') } : null,
    m.struck ? { id: 'struck', sample: <Text variant="mono" color={c.brand} style={{ textDecorationLine: 'line-through' }}>NAME</Text>, text: m.again ? `written to, still open. ${nf(m.again)} of them said ${m.again === 1 ? 'it' : 'they'} deleted ${whom} and ${m.again === 1 ? 'was' : 'were'} asked again.` : 'written to, still open', n: nf(m.struck), onPress: go('struck') } : null,
    m.gone ? { id: 'gone', sample: null, text: m.gone === 1 ? `says it deleted ${whom}` : `say they deleted ${whom}`, n: nf(m.gone), onPress: go('gone') } : null,
    m.faint ? { id: 'faint', sample: <Text variant="mono" color="#8A837B">NAME</Text>, text: 'closed without a deletion, or stuck', n: nf(m.faint), onPress: go('faint') } : null,
    // The marks of the ring: a solid stretch while a page shows the person, dots once it is gone.
    m.pagesUp ? { id: 'pages-up', sample: <View style={{ width: 32, height: 4, backgroundColor: c.ink }} />, text: m.pagesUp === 1 ? 'people-search page still up' : 'people-search pages still up', n: nf(m.pagesUp), onPress: pagesLink } : null,
    m.pagesGone ? { id: 'pages', sample: <Dots />, text: m.pagesGone === 1 ? 'page gone' : 'pages gone', n: `${nf(m.pagesGone)} of ${nf(pages)}`, onPress: pagesLink } : null,
  ].filter((r) => r !== null)
  return (
    <View>
      {rows.map(({ id, ...r }, i) => (
        <KeyRow key={id} {...r} first={i === 0} />
      ))}
    </View>
  )
}

/** The drawing with its key: what every update shows, as it stands now. */
export function ListPanel({ marks, whom, links, style }: { marks: PageMarks; whom?: string; links?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <InkPanel style={style}>
      <View style={{ width: '100%', maxWidth: 560, alignSelf: 'center' }}>
        <ListGlobe marks={marks} />
      </View>
      <View style={{ marginTop: space.lg }}>
        <MarksKey marks={marks} whom={whom} links={links} />
      </View>
    </InkPanel>
  )
}
