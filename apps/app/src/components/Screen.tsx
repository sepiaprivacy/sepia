import { createContext, useContext, useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { RefreshControl, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { maxContentWidth, maxReadingWidth, maxSectionWidth, space } from '../theme/tokens'
import { KeyboardSafe, keyboardScroll } from './KeyboardSafe'
import { Text } from './Text'

const WIDTH = { wide: maxContentWidth, column: maxSectionWidth, reading: maxReadingWidth } as const

/** Is the navigation rail showing? Set by the root layout. */
export const RailContext = createContext(false)

/** Beside the rail every page, and the way back over it, starts on one left edge. Without a rail a page is centred. */
export const usePageEdge = () => ({ alignSelf: useContext(RailContext) ? 'flex-start' : 'center' }) as const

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
}: {
  /** For a page that scrolls itself to one of its parts. */
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>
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
  return (
    // The top inset is outside what scrolls, so nothing passes under the clock.
    <KeyboardSafe style={{ backgroundColor: c.bg, paddingTop: topInset ? insets.top : 0 }}>
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1, backgroundColor: c.bg }}
        contentContainerStyle={{ paddingTop: topInset ? (wide ? space.xxxl : space.xl) : wide ? space.lg : space.sm, paddingBottom: insets.bottom + space.xxxl, paddingHorizontal: wide ? space.xxxl : space.lg }}
        {...keyboardScroll}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing}
              tintColor={c.brand}
              colors={[c.brand]}
              onRefresh={async () => {
                setRefreshing(true)
                haptics.select()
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
      </ScrollView>
    </KeyboardSafe>
  )
}
