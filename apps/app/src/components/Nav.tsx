import { useCallback } from 'react'
import { Pressable, View } from 'react-native'
import { router, usePathname } from 'expo-router'
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAuditOnly, useDashboard } from '../api'
import { useBack } from '../lib/back'
import { haptics } from '../lib/haptics'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { night, radius, space } from '../theme/tokens'
import { LogoLockup } from './Logo'
import { Text } from './Text'

// The app's navigation is the site's: a solid ink bar with mono labels, whatever the scheme. A bar along the bottom on
// phones, a rail on the left on wide screens.

const TABS = [
  { href: '/home', label: 'Home' },
  { href: '/requests', label: 'Requests' },
  { href: '/progress', label: 'Progress' },
  { href: '/settings', label: 'Settings' },
] as const
type Href = (typeof TABS)[number]['href']

/** Which tab a page belongs to: its own, or the one that leads to it. */
export function tabFor(path: string): Href {
  if (path.startsWith('/request')) return '/requests'
  if (/^\/(progress|activity|update|report)/.test(path)) return '/progress'
  if (/^\/(home|task|people-search|mailbox|message)/.test(path)) return '/home'
  return '/settings'
}

function Item({ href, label, count, active, tall, onPress }: { href: Href; label: string; count?: number; active: boolean; tall?: boolean; /** The tab bar's own way there, on a phone. */ onPress?: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      role={NATIVE ? 'tab' : 'link'}
      aria-current={active ? 'page' : undefined}
      accessibilityState={{ selected: active }}
      accessibilityLabel={count ? `${label}, ${count} ${count === 1 ? 'needs' : 'need'} you` : label}
      // The words stay small so that four fit. Held down at large text sizes, iOS shows them big in the middle of the screen.
      accessibilityShowsLargeContentViewer
      accessibilityLargeContentTitle={label}
      onPress={onPress ?? (() => router.navigate(href))}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: tall ? 'center' : 'space-between',
        gap: 6,
        flex: tall ? 1 : undefined,
        minHeight: tall && NATIVE ? 48 : 44,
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

function Items({ tall, go }: { tall?: boolean; go?: (href: Href, active: boolean) => void }) {
  const active = tabFor(usePathname())
  const needs = useDashboard().data?.tasks.length ?? 0
  // An audit-only install writes to nobody, so it has no requests to show.
  const auditOnly = useAuditOnly()
  return TABS.filter((t) => !(auditOnly && t.href === '/requests')).map((t) => <Item key={t.href} {...t} count={t.href === '/home' ? needs : 0} active={active === t.href} tall={tall} onPress={go && (() => go(t.href, active === t.href))} />)
}

/** What the tab navigator hands to its bar, as far as it is used here. */
interface TabBarProps {
  state: { routes: { key: string; name: string }[] }
  emitter: { emit: (e: { type: 'tabPress'; target?: string; canPreventDefault: true }) => { defaultPrevented: boolean } }
  navigateToTab: (routeKey: string) => void
}

/**
 * Phones: the four tabs along the bottom. A press goes through the tab navigator, so the open tab's page hears it and
 * goes back to its top, as in every app with a bar like this.
 */
export function TabBar({ state, emitter, navigateToTab }: TabBarProps) {
  const insets = useSafeAreaInsets()
  const go = (href: Href, active: boolean) => {
    const key = state.routes.find((r) => r.name === href.slice(1))?.key
    const pressed = emitter.emit({ type: 'tabPress', target: key, canPreventDefault: true })
    if (active || !key || pressed.defaultPrevented) return
    haptics.select()
    navigateToTab(key)
  }
  return (
    <PaletteOverride palette={night}>
      <View role={NATIVE ? 'tablist' : 'navigation'} aria-label="Main" style={{ backgroundColor: night.bg, borderTopWidth: 1, borderTopColor: night.line, paddingHorizontal: 6, paddingTop: 6, paddingBottom: Math.max(6, insets.bottom), flexDirection: 'row', gap: 2 }}>
        <Items tall go={NATIVE ? go : undefined} />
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
 * so the link leads to the dashboard. The same after setup, which can end on the page about the people on the plan, and after an alert.
 *
 * On a phone the bar takes over the title once the page's own has scrolled away (`past`), with a line under it.
 */
export function BackBar({ fallback = '/home', label = 'Back', title, past = false }: { fallback?: string; label?: string; title?: string; past?: boolean }) {
  const { c } = useTheme()
  const motion = useMotion()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const go = useCallback(() => (router.canGoBack() ? router.back() : router.replace(fallback as never)), [fallback])
  // Android's own back does the same. On a page with nothing before it, it would leave the app.
  useBack(go)
  return (
    <View style={{ backgroundColor: c.bg, paddingTop: insets.top + (wide ? space.lg : NATIVE ? 0 : space.xs), paddingHorizontal: wide ? space.xxxl : space.lg, borderBottomWidth: NATIVE ? 1 : 0, borderBottomColor: past ? c.line : 'transparent', flexDirection: 'row', alignItems: 'center' }}>
      <Pressable role={NATIVE ? 'button' : 'link'} accessibilityLabel={label} accessibilityShowsLargeContentViewer accessibilityLargeContentTitle={label} onPress={go} hitSlop={NATIVE ? { left: space.lg, right: space.sm } : undefined} style={{ minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start', paddingRight: space.lg }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <Text variant="micro" maxFontSizeMultiplier={1.5} style={{ textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
            ← {label}
          </Text>
        )}
      </Pressable>
      {title && past ? (
        // The page's own title is the heading; this one repeats it for the eye.
        <Animated.View entering={motion(FadeIn.duration(150))} exiting={motion(FadeOut.duration(100))} style={{ position: 'absolute', left: 96, right: 96, bottom: 0, height: 48, justifyContent: 'center' }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text center numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ fontWeight: '500' }}>
            {title}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  )
}
