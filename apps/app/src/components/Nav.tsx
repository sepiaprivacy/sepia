import { useCallback } from 'react'
import { Pressable, View } from 'react-native'
import { router, usePathname } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAuditOnly, useDashboard } from '../api'
import { useBack } from '../lib/back'
import { haptics } from '../lib/haptics'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { night, radius, space } from '../theme/tokens'
import { LogoLockup } from './Logo'
import { Text } from './Text'

// The app's navigation is the site's: a solid ink bar with mono labels, whatever the scheme. A bar along the bottom on
// phones, a rail on the left on wide screens.

const TABS = [
  { href: '/home', label: 'Home' },
  { href: '/requests', label: 'Requests' },
  { href: '/activity', label: 'Activity' },
  { href: '/settings', label: 'Settings' },
] as const
type Href = (typeof TABS)[number]['href']

/** Which tab a page belongs to: its own, or the one that leads to it. */
export function tabFor(path: string): Href {
  if (path.startsWith('/request')) return '/requests'
  if (path.startsWith('/activity')) return '/activity'
  if (/^\/(home|task|people-search|mailbox|message)/.test(path)) return '/home'
  return '/settings'
}

function Item({ href, label, count, active, tall }: { href: Href; label: string; count?: number; active: boolean; tall?: boolean }) {
  const { c } = useTheme()
  return (
    <Pressable
      role="link"
      aria-current={active ? 'page' : undefined}
      accessibilityState={{ selected: active }}
      accessibilityLabel={count ? `${label}, ${count} ${count === 1 ? 'needs' : 'need'} you` : label}
      onPress={() => {
        haptics.select()
        router.navigate(href)
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: tall ? 'center' : 'space-between',
        gap: 6,
        flex: tall ? 1 : undefined,
        minHeight: 44,
        paddingHorizontal: tall ? 0 : space.md,
        borderRadius: radius.md,
        backgroundColor: active ? 'rgba(241,238,231,0.1)' : pressed || hovered ? 'rgba(241,238,231,0.05)' : 'transparent',
      })}
    >
      <Text variant="micro" tone={active ? 'ink' : 'muted'} maxFontSizeMultiplier={1.3} numberOfLines={1}>
        {label}
      </Text>
      {count ? (
        <View style={{ borderRadius: 3, paddingHorizontal: 5, backgroundColor: 'rgba(241,238,231,0.16)' }}>
          <Text variant="micro" maxFontSizeMultiplier={1.3}>
            {count}
          </Text>
        </View>
      ) : null}
    </Pressable>
  )
}

function Items({ tall }: { tall?: boolean }) {
  const active = tabFor(usePathname())
  const needs = useDashboard().data?.tasks.length ?? 0
  // An audit-only install writes to nobody, so it has no requests to show.
  const auditOnly = useAuditOnly()
  return TABS.filter((t) => !(auditOnly && t.href === '/requests')).map((t) => <Item key={t.href} {...t} count={t.href === '/home' ? needs : 0} active={active === t.href} tall={tall} />)
}

/** Phones: the four tabs along the bottom. */
export function TabBar() {
  const insets = useSafeAreaInsets()
  return (
    <PaletteOverride palette={night}>
      <View role="navigation" aria-label="Main" style={{ backgroundColor: night.bg, borderTopWidth: 1, borderTopColor: night.line, paddingHorizontal: 6, paddingTop: 6, paddingBottom: Math.max(6, insets.bottom), flexDirection: 'row', gap: 2 }}>
        <Items tall />
      </View>
    </PaletteOverride>
  )
}

/** Wide screens: a rail that stays while you move through the app, with the logo at its head. */
export function Rail() {
  const insets = useSafeAreaInsets()
  return (
    <PaletteOverride palette={night}>
      <View role="navigation" aria-label="Main" style={{ width: 232, backgroundColor: night.bg, borderRightWidth: 1, borderRightColor: night.line, paddingHorizontal: space.md, paddingTop: insets.top + space.xl, gap: space.xxl }}>
        <Pressable role="link" accessibilityLabel="Sepia Privacy, home" onPress={() => router.navigate('/home')} style={{ paddingHorizontal: space.md, minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
          <LogoLockup height={28} />
        </Pressable>
        <View style={{ gap: 2 }}>
          <Items />
        </View>
      </View>
    </PaletteOverride>
  )
}

/**
 * The bar over a page that was opened from another: the way back, and nothing else (the page carries its own title).
 * On the web a page can be opened directly, from an email, a bookmark or a reload. There is then nothing to go back to,
 * so the link leads to the dashboard. The same after setup, which ends on the family page, and after an alert.
 */
export function BackBar({ fallback = '/home', label = 'Back' }: { fallback?: string; label?: string }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const go = useCallback(() => (router.canGoBack() ? router.back() : router.replace(fallback as never)), [fallback])
  // Android's own back does the same. On a page with nothing before it, it would leave the app.
  useBack(go)
  return (
    <View style={{ backgroundColor: c.bg, paddingTop: insets.top + (wide ? space.lg : space.xs), paddingHorizontal: wide ? space.xxxl : space.lg }}>
      <Pressable role="link" accessibilityLabel={label} onPress={go} style={{ minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start', paddingRight: space.lg }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <Text variant="micro" style={{ textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
            ← {label}
          </Text>
        )}
      </Pressable>
    </View>
  )
}
