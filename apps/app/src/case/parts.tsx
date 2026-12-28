import { useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { AccessibilityInfo, Pressable, View, type Text as RNText, type StyleProp, type ViewStyle } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import Animated, { Easing, FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import { balanced, Text } from '../components/Text'
import { usePageEdge } from '../components/Screen'
import type { Live, Said } from '../lib/case'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { maxSectionWidth, night, space } from '../theme/tokens'

// The parts of the people-search page. Words, weight and room do the work: no counters, no dots, no small capitals.

/** Words that can be pressed, among other words. */
export function Link({ label, says, onPress, role = 'button', expanded, quiet, small, style }: { label: string; /** For a screen reader, where the words alone are not enough. */ says?: string; onPress: () => void; role?: 'button' | 'link'; expanded?: boolean; quiet?: boolean; small?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable role={role} aria-expanded={expanded} accessibilityLabel={says ?? label} onPress={onPress} style={[{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }, style]}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <Text variant={small ? 'caption' : 'body'} tone={quiet && !pressed && !hovered ? 'muted' : 'ink'} style={{ textDecorationLine: 'underline' }}>
          {label}
        </Text>
      )}
    </Pressable>
  )
}

/** Something there is little reason to look at, closed until somebody asks for it. */
export function Fold({ label, quiet, children }: { label: string; quiet?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <View style={{ gap: space.md }}>
      <Link label={label} says={label} expanded={open} quiet={quiet} onPress={() => setOpen(!open)} />
      {open ? children : null}
    </View>
  )
}

/** A line of the page that opens to the rest of what it says, in the same form as a listing. */
export function Opens({ label, first, children }: { label: string; first?: boolean; children: ReactNode }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
      <Pressable role="button" aria-expanded={open} accessibilityLabel={label} onPress={() => setOpen(!open)} style={{ paddingVertical: space.lg }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <View style={{ flexDirection: 'row', gap: space.lg }}>
            <Text style={{ flex: 1, textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>{label}</Text>
            <Chevron open={open} hot={pressed || !!hovered} />
          </View>
        )}
      </Pressable>
      {open ? <View style={{ paddingTop: space.xs, paddingBottom: space.xl }}>{children}</View> : null}
    </View>
  )
}

export function Chevron({ open, hot }: { open: boolean; hot: boolean }) {
  const { c } = useTheme()
  const { large, scale } = useLayout()
  return (
    <View style={{ height: 24 * scale, justifyContent: 'center' }} aria-hidden>
      <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={large ? 24 : 18} color={hot ? c.ink : c.muted} />
    </View>
  )
}

/** A part of the page under its heading. */
export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: space.md }}>
      <Heading>{title}</Heading>
      {children}
    </View>
  )
}

/** The head of a group inside something that was opened, so that a screen reader can skip from one to the next. */
export const Subheading = ({ children }: { children: ReactNode }) => (
  <Text role="heading" aria-level={3} style={{ fontWeight: '500' }}>
    {children}
  </Text>
)

/** Where a reader is put. */
export type At = Ref<ComponentRef<typeof RNText>>

/** `at`: where a reader is put when it comes up (useFocusOn). */
export function Heading({ children, at }: { children: ReactNode; at?: At }) {
  return (
    <Text ref={at} tabIndex={at ? -1 : undefined} variant="headline" aria-level={2} style={{ fontSize: 22, lineHeight: 28, letterSpacing: -0.4, ...(at ? ({ outlineStyle: 'none' } as object) : null) }}>
      {children}
    </Text>
  )
}

/** The page's answer on ink, and under it what the agent does at this moment. `said` null: not known yet. */
export function Band({ said, live, share, action }: { said: Said | null; live: Live | null; /** How much of a running search is done, 0 to 1. Null: none runs. */ share: number | null; action?: ReactNode }) {
  const { wide } = useLayout()
  const edge = usePageEdge()
  const motion = useMotion()
  return (
    <PaletteOverride palette={night}>
      <View style={{ backgroundColor: night.bg, borderBottomWidth: share === null ? 1 : 0, borderBottomColor: night.line }}>
        {/* Pulled down on a phone, the page shows more ink above it and not a strip of paper. */}
        {NATIVE ? <View style={{ position: 'absolute', top: -1000, left: 0, right: 0, height: 1000, backgroundColor: night.bg }} /> : null}
        <View style={{ paddingHorizontal: wide ? space.xxxl : space.lg, paddingTop: wide ? space.xl : space.md, paddingBottom: wide ? 44 : space.xxl }}>
          <View style={[{ width: '100%', maxWidth: maxSectionWidth, gap: wide ? space.lg : space.md }, edge]}>
            {/* Read out when it changes: a listing was found, or one is gone. */}
            <View accessibilityLiveRegion="polite" aria-live="polite">
            <Text variant="display" aria-level={1} tone={said ? 'ink' : 'muted'} style={[wide ? { fontSize: 42, lineHeight: 48, letterSpacing: -1.4, maxWidth: 800 } : { fontSize: 30, lineHeight: 36, letterSpacing: -0.9 }, balanced]}>
              {/* A number stays on the line of its word. */}
              {said?.lead.replace(/(\d+) /g, '$1\u00a0') ?? 'People-search sites'}
            </Text>
            </View>
            {said?.more ? (
              <Text tone="muted" style={[{ maxWidth: 660 }, wide ? { fontSize: 19, lineHeight: 28 } : { fontSize: 17, lineHeight: 25 }]}>
                {said.more}
              </Text>
            ) : null}
            {/* Each new step is read out. Its reason is there to be read, and is not announced: steps can come every few seconds. */}
            {live ? (
              <View style={{ maxWidth: 660, paddingTop: space.sm, gap: 2 }}>
                <View accessibilityLiveRegion="polite" aria-live="polite">
                  <Animated.View key={live.id} entering={motion(FadeIn.duration(500))}>
                    <Text tone={live.busy ? 'ink' : 'muted'}>{live.what}</Text>
                  </Animated.View>
                </View>
                {live.why ? (
                  <Animated.View key={`${live.id}-why`} entering={motion(FadeIn.duration(500))}>
                    <Text tone="muted">{live.why}</Text>
                  </Animated.View>
                ) : null}
              </View>
            ) : null}
            {action}
          </View>
        </View>
        {share === null ? null : <Progress share={share} />}
      </View>
    </PaletteOverride>
  )
}

/**
 * The edge between ink and paper while a search runs: the part that is done is drawn, and a light goes along the rest for as
 * long as somebody works on it. The numbers stand above in words. With reduced motion only the drawn part is there.
 */
function Progress({ share }: { share: number }) {
  const { c } = useTheme()
  const still = useReducedMotion()
  const at = useSharedValue(0)
  useEffect(() => {
    at.value = still ? 0 : withRepeat(withTiming(1, { duration: 2600, easing: Easing.inOut(Easing.quad) }), -1, false)
  }, [still, at])
  const done = Math.round(Math.min(1, Math.max(0, share)) * 100)
  const light = useAnimatedStyle(() => ({ left: `${done + (100 - done) * at.value * 0.88}%`, opacity: Math.sin(Math.PI * at.value) }))
  return (
    <View aria-hidden style={{ height: 3, backgroundColor: c.sunken2, overflow: 'hidden' }}>
      <View style={{ width: `${done}%`, height: 3, backgroundColor: c.brand }} />
      {still ? null : <Animated.View style={[{ position: 'absolute', top: 0, width: '12%', height: 3, backgroundColor: c.brand }, light]} />}
    </View>
  )
}

/**
 * Puts the reader on what came next after an answer, because the button they pressed is gone: `ref` goes on its heading. Call `answered`
 * with the answer. It holds for one change: what a later refetch brings does not pull anybody away from what they read or type.
 */
export function useFocusOn(id: string) {
  const ref = useRef<ComponentRef<typeof RNText>>(null)
  const last = useRef(id)
  const due = useRef(false)
  useEffect(() => {
    if (last.current === id) return
    last.current = id
    if (!due.current || !ref.current) return
    due.current = false
    if (NATIVE) AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus')
    else (ref.current as unknown as HTMLElement).focus()
  }, [id])
  return { ref, answered: () => void (due.current = true) }
}
