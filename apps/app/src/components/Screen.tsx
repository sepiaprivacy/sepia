import { createContext, useContext, useImperativeHandle, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { RefreshControl, View, type ScrollView, type StyleProp, type ViewStyle } from 'react-native'
import { useNavigation, useScrollToTop } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { NATIVE } from '../lib/platform'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { maxContentWidth, maxReadingWidth, maxSectionWidth, space } from '../theme/tokens'
import { KeyboardSafe, PageScroll } from './KeyboardSafe'
import { Text } from './Text'

const WIDTH = { wide: maxContentWidth, column: maxSectionWidth, reading: maxReadingWidth } as const

/** Is the navigation rail showing? Set by the root layout. */
export const RailContext = createContext(false)

/** Beside the rail every page, and the way back over it, starts on one left edge. Without a rail a page is centred. */
export const usePageEdge = () => ({ alignSelf: useContext(RailContext) ? 'flex-start' : 'center' }) as const

/**
 * Has the page moved so far that its title is gone? Under a bar, the bar then shows the title and a line below it, which
 * is what a phone's own bar does (Nav.tsx, BackBar). Never in a browser.
 */
export function usePastTitle(topInset: boolean) {
  const navigation = useNavigation()
  const [past, setPast] = useState(false)
  const onPast = (now: boolean) => {
    setPast(now)
    if (!topInset) navigation.setOptions({ headerShadowVisible: now } as object)
  }
  return { past, onPast: NATIVE ? onPast : undefined }
}

/** Where a page ends under the clock, once something has gone there. */
export function TopLine({ show }: { show: boolean }) {
  const { c } = useTheme()
  return NATIVE ? <View style={{ height: 1, marginBottom: -1, zIndex: 1, backgroundColor: show ? c.line : 'transparent' }} /> : null
}

/**
 * A scrolling page: safe areas, pull-to-refresh, and a width on wide screens: `wide` for the dashboard, `column` for
 * pages made of sections, `reading` for one column of text.
 */
export function Screen({
  children,
  title,
  subtitle,
  right,
  onRefresh,
  width = 'wide',
  contentStyle,
  topInset = true,
  top,
  scrollRef,
  band,
}: {
  /** For a page that scrolls itself to one of its parts. */
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>
  /** The page's answer, on ink from edge to edge, above everything else. Such a page has no title of its own (src/case/Band.tsx). */
  band?: ReactNode
  /** Above the title: the profile switcher or the "viewing someone else" banner. */
  top?: ReactNode
  children: ReactNode
  title?: string
  subtitle?: string
  right?: ReactNode
  onRefresh?: () => Promise<unknown>
  width?: keyof typeof WIDTH
  contentStyle?: StyleProp<ViewStyle>
  topInset?: boolean
}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { wide } = useLayout()
  const edge = usePageEdge()
  const [refreshing, setRefreshing] = useState(false)
  const own = useRef<ComponentRef<typeof ScrollView>>(null)
  useImperativeHandle(scrollRef, () => own.current!, [])
  // The tab somebody is on, pressed again, goes back to the top, as everywhere on a phone.
  useScrollToTop(own)
  const { past, onPast } = usePastTitle(topInset)
  const above = topInset ? (wide ? space.xxxl : NATIVE ? space.lg : space.xl) : wide ? space.lg : space.sm
  const room = { paddingTop: band ? (wide ? space.xxxl : space.xxl) : above, paddingHorizontal: wide ? space.xxxl : space.lg }
  const page = (
    <View style={[{ width: '100%', maxWidth: WIDTH[width], gap: space.xxl }, edge, contentStyle]}>
      {top}
      {title ? (
        <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'flex-end' : 'flex-start', justifyContent: 'space-between', gap: space.md }}>
          <View style={{ flexShrink: 1 }}>
            <Text variant={wide ? 'display' : 'title'}>{title}</Text>
            {subtitle ? (
              <Text tone="muted" style={{ marginTop: space.sm, maxWidth: 560 }}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {right}
        </View>
      ) : null}
      {children}
    </View>
  )
  return (
    // The top inset is outside what scrolls, so nothing passes under the clock.
    <KeyboardSafe style={{ backgroundColor: c.bg, paddingTop: topInset ? insets.top : 0 }}>
      {topInset ? <TopLine show={past} /> : null}
      <PageScroll
        ref={own}
        onPast={onPast}
        style={{ flex: 1, backgroundColor: c.bg }}
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxxl, ...(band ? null : room) }}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing}
              tintColor={c.brand}
              colors={[c.brand]}
              onRefresh={async () => {
                setRefreshing(true)
                try {
                  await onRefresh()
                } finally {
                  setRefreshing(false)
                }
              }}
            />
          ) : undefined
        }
      >
        {band ? (
          <>
            {band}
            <View style={room}>{page}</View>
          </>
        ) : (
          page
        )}
      </PageScroll>
    </KeyboardSafe>
  )
}
