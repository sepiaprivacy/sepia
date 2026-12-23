import { useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { RefreshControl, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { maxColumnWidth, maxContentWidth, space } from '../theme/tokens'
import { Text } from './Text'

/**
 * A scrolling page: safe areas, pull-to-refresh, and a centred column on wide screens
 * (`width="wide"` for the dashboard's two-column layout, `"column"` for reading pages).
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
  width?: 'wide' | 'column'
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
      contentContainerStyle={{ paddingTop: (topInset ? insets.top : 0) + (wide ? space.xxl : space.lg), paddingBottom: insets.bottom + space.xxxl, paddingHorizontal: wide ? space.xxl : space.lg }}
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
      <View style={[{ width: '100%', maxWidth: width === 'wide' ? maxContentWidth : maxColumnWidth + 120, alignSelf: 'center', gap: space.xl }, contentStyle]}>
        {top}
        {title ? (
          <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'flex-start', justifyContent: 'space-between', gap: space.md }}>
            <View style={{ flexShrink: 1 }}>
              <Text variant="title">{title}</Text>
              {subtitle ? (
                <Text tone="muted" style={{ marginTop: 2 }}>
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
