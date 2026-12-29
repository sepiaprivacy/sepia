import { useCallback, useState } from 'react'
import { Pressable, View } from 'react-native'
import { router, useNavigation, usePathname } from 'expo-router'
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useNews } from '../api'
import { useBack } from '../lib/back'
import { haptics } from '../lib/haptics'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { nf } from '../lib/format'
import { useTheme } from '../theme/ThemeProvider'
import { margin } from '../theme/tokens'
import { LogoMark } from './Logo'
import { Text } from './Text'

// Four places, one word each, and one line at the top right: What's new. On a phone the places stand along the bottom, on paper: ink is for proof. On a
// wide screen they stand in one line over the page. No icons, and one number in all: how much is new.

const PLACES = [
  { href: '/home', label: 'Home', wide: 'Home' },
  { href: '/reports', label: 'Reports', wide: 'Reports' },
  { href: '/information', label: 'Information', wide: 'Information' },
  { href: '/settings', label: 'Settings', wide: 'Settings' },
] as const
type Href = (typeof PLACES)[number]['href']

/** Which place a page belongs to: its own, or the one that leads to it. What's new belongs to none. */
export function placeOf(path: string): Href | null {
  if (path.startsWith('/whats-new') || path.startsWith('/update')) return null
  if (/^\/(home|task|help-us)/.test(path)) return '/home'
  if (/^\/(reports|report|request|search|removal|message\/|mailbox)/.test(path)) return '/reports'
  if (/^\/(information|authorization|delete-account)/.test(path)) return '/information'
  return '/settings'
}

/** How a page is called on the way back to it. */
const CALLED: Record<string, string> = {
  home: 'Home',
  reports: 'Reports',
  information: 'Information',
  settings: 'Settings',
  'whats-new': 'What’s new',
  'help-us': 'What would help',
  'search/[id]': 'The search',
  'removal/[listingId]': 'The removal',
  'request/[ref]': 'The request',
  'message/[id]': 'The message',
  'report/[kind]': 'The report',
  'task/[id]': 'The question',
  mailbox: 'Every message',
  authorization: 'What you signed',
  people: 'People',
  plan: 'Your plan',
  help: 'Help',
}

interface Route {
  name: string
  state?: { index?: number; routes: { name: string }[] }
}
/**
 * The way back, called by the name of the page it leads to. On the web a page can be opened directly, from an email, a bookmark or a
 * reload: there is then nothing to go back to, and the way leads to the place it belongs to.
 */
export function useWayBack(): { label: string; go: () => void } {
  const navigation = useNavigation()
  const path = usePathname()
  const [label] = useState(() => {
    const state = navigation.getState() as { index: number; routes: Route[] } | undefined
    const from = router.canGoBack() ? state?.routes[state.index - 1] : undefined
    const inner = from?.name === '(tabs)' ? (from.state?.routes[from.state.index ?? 0]?.name ?? 'home') : from?.name
    return (inner && CALLED[inner]) || (PLACES.find((p) => p.href === placeOf(path))?.wide ?? 'Home')
  })
  const go = useCallback(() => (router.canGoBack() ? router.back() : router.replace(placeOf(path) ?? '/home')), [path])
  return { label, go }
}

function Place({ href, label, active, bar, onPress }: { href: Href; label: string; active: boolean; bar?: boolean; /** The tab bar's own way there, on a phone. */ onPress?: () => void }) {
  return (
    <Pressable
      role={bar && NATIVE ? 'tab' : 'link'}
      aria-current={active ? 'page' : undefined}
      accessibilityState={{ selected: active }}
      accessibilityLabel={label}
      // The words stay small so that four fit. Held down at large text sizes, iOS shows them big in the middle of the screen.
      accessibilityShowsLargeContentViewer
      accessibilityLargeContentTitle={label}
      onPress={onPress ?? (() => router.navigate(href))}
      hitSlop={bar ? { left: 8, right: 8 } : undefined}
      style={{ minHeight: bar ? 48 : 44, justifyContent: 'center' }}
    >
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <Text variant={bar ? 'small' : 'body'} tone={active ? 'ink' : 'muted'} maxFontSizeMultiplier={bar ? 1.25 : undefined} numberOfLines={1} style={{ fontSize: bar ? 15 : 16, fontWeight: active ? '500' : '400', textDecorationLine: !active && (pressed || hovered) ? 'underline' : 'none' }}>
          {label}
        </Text>
      )}
    </Pressable>
  )
}

/** What the tab navigator hands to its bar, as far as it is used here. */
interface TabBarProps {
  state: { routes: { key: string; name: string }[] }
  emitter: { emit: (e: { type: 'tabPress'; target?: string; canPreventDefault: true }) => { defaultPrevented: boolean } }
  navigateToTab: (routeKey: string) => void
}

/**
 * Phones: the four places along the bottom. A press goes through the tab navigator, so the open tab's page hears it and
 * goes back to its top, as in every app with a bar like this.
 */
export function TabBar({ state, emitter, navigateToTab }: TabBarProps) {
  const insets = useSafeAreaInsets()
  const { c } = useTheme()
  const at = placeOf(usePathname())
  const go = (href: Href, active: boolean) => {
    const key = state.routes.find((r) => r.name === href.slice(1))?.key
    const pressed = emitter.emit({ type: 'tabPress', target: key, canPreventDefault: true })
    if (active || !key || pressed.defaultPrevented) return
    haptics.select()
    navigateToTab(key)
  }
  return (
    <View role={NATIVE ? 'tablist' : 'navigation'} aria-label="Main" style={{ backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.line, paddingHorizontal: margin.phone, paddingBottom: Math.max(4, insets.bottom), flexDirection: 'row', justifyContent: 'space-between' }}>
      {PLACES.map((p) => (
        <Place key={p.href} href={p.href} label={p.label} active={at === p.href} bar onPress={NATIVE ? () => go(p.href, at === p.href) : undefined} />
      ))}
    </View>
  )
}

/** The mark, which leads home. */
export function HomeMark() {
  return (
    <Pressable role="link" accessibilityLabel="Sepia Privacy, home" onPress={() => router.navigate('/home')} hitSlop={6} style={{ minHeight: 44, justifyContent: 'center', marginLeft: -3 }}>
      <LogoMark size={30} />
    </Pressable>
  )
}

/** Wide screens: the mark and the four places, in one line over the page. */
export function Places() {
  const at = placeOf(usePathname())
  return (
    <View role="navigation" aria-label="Main" style={{ flexDirection: 'row', alignItems: 'center', columnGap: 26 }}>
      <View style={{ marginRight: 8 }}>
        <HomeMark />
      </View>
      {PLACES.map((p) => (
        <Place key={p.href} href={p.href} label={p.wide} active={at === p.href} />
      ))}
    </View>
  )
}

/** "What's new 4". No number when there is nothing. */
export function WhatsNew() {
  const n = useNews().data?.unread ?? 0
  const here = usePathname().startsWith('/whats-new')
  return (
    <Pressable role="link" aria-current={here ? 'page' : undefined} accessibilityLabel={n ? `What’s new, ${n} unread` : 'What’s new'} onPress={() => router.navigate('/whats-new')} style={{ minHeight: 44, justifyContent: 'center' }}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <Text maxFontSizeMultiplier={1.6} style={{ fontSize: 16, fontWeight: here ? '500' : '400', textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
          What’s new{n ? <Text style={{ fontSize: 16, fontWeight: '500' }}>{`  ${nf(n)}`}</Text> : null}
        </Text>
      )}
    </Pressable>
  )
}

/** Phones: the way back over a page that was opened from another. It takes over the title once the page's own has scrolled away (`past`), with a line under it. */
export function BackBar({ title, past = false }: { title?: string; past?: boolean }) {
  const { c } = useTheme()
  const motion = useMotion()
  const insets = useSafeAreaInsets()
  const { label, go } = useWayBack()
  // Android's own back does the same. On a page with nothing before it, it would leave the app.
  useBack(go)
  return (
    <View style={{ backgroundColor: c.bg, paddingTop: insets.top + (NATIVE ? 0 : 4), paddingHorizontal: margin.phone, borderBottomWidth: NATIVE ? 1 : 0, borderBottomColor: past ? c.line : 'transparent', flexDirection: 'row', alignItems: 'center' }}>
      <Pressable role={NATIVE ? 'button' : 'link'} accessibilityLabel={`Back to ${label}`} accessibilityShowsLargeContentViewer accessibilityLargeContentTitle={label} onPress={go} hitSlop={NATIVE ? { left: margin.phone, right: 8 } : undefined} style={{ minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start', paddingRight: 16 }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <Text tone="muted" maxFontSizeMultiplier={1.5} style={{ fontSize: 16, textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
            {`‹  ${label}`}
          </Text>
        )}
      </Pressable>
      {title && past ? (
        // The page's own title is the heading; this one repeats it for the eye.
        <Animated.View entering={motion(FadeIn.duration(150))} exiting={motion(FadeOut.duration(100))} style={{ position: 'absolute', left: 130, right: 20, bottom: 0, height: 48, justifyContent: 'center' }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ fontWeight: '500', textAlign: 'right' }}>
            {title}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  )
}

/** Wide screens: the same, as a word over the title. */
export function BackLink() {
  const { label, go } = useWayBack()
  // What's new stands in the line above, on every page: there is nothing to go back over.
  if (usePathname().startsWith('/whats-new')) return null
  return (
    <Pressable role="link" accessibilityLabel={`Back to ${label}`} onPress={go} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
      <Text variant="small" tone="muted" style={{ textDecorationLine: 'underline' }}>
        {label}
      </Text>
    </Pressable>
  )
}
