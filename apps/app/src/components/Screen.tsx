import { useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { RefreshControl, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { maxContentWidth, maxReadingWidth, maxSectionWidth, space } from '../theme/tokens'
import { Text } from './Text'

const WIDTH = { wide: maxContentWidth, column: maxSectionWidth, reading: maxReadingWidth } as const

/**
 * A scrolling page: safe areas, pull-to-refresh, and a centred column on wide screens: `wide` for the dashboard,
 * `column` for pages made of sections, `reading` for one column of text.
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
  const [refreshing, setRefreshing] = useState(false)
  return (
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingTop: topInset ? insets.top + (wide ? space.xxxl : space.xl) : wide ? space.lg : space.sm, paddingBottom: insets.bottom + space.xxxl, paddingHorizontal: wide ? space.xxxl : space.lg }}
      keyboardShouldPersistTaps="handled"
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
      <View style={[{ width: '100%', maxWidth: WIDTH[width], alignSelf: 'center', gap: space.xxl }, contentStyle]}>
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
  )
}
