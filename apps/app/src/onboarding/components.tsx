import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Ionicons from '@expo/vector-icons/Ionicons'
import Animated, { Easing, FadeIn, FadeInDown, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated'
import { Button, type ButtonProps } from '../components/ui'
import { Text } from '../components/Text'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { maxColumnWidth, radius, space } from '../theme/tokens'

/** Thin sepia progress rule with the phase name, plus a back chevron. */
export function ProgressHeader({ progress, phase, onBack }: { progress: number; phase: string; onBack?: () => void }) {
  const { c } = useTheme()
  const reduced = useReducedMotion()
  const w = useSharedValue(progress)
  useEffect(() => {
    w.value = reduced ? progress : withTiming(progress, { duration: 300, easing: Easing.inOut(Easing.ease) })
  }, [progress, w, reduced])
  const bar = useAnimatedStyle(() => ({ width: `${Math.round(w.value * 1000) / 10}%` }))
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, height: 48 }}>
      <Pressable
        onPress={onBack}
        disabled={!onBack}
        role="button"
        accessibilityLabel="Back"
        aria-hidden={!onBack}
        hitSlop={12}
        style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center', opacity: onBack ? 1 : 0 }}
      >
        <Ionicons name="chevron-back" size={24} color={c.muted} />
      </Pressable>
      <View style={{ flex: 1 }}>
        <View
          style={{ height: 4, borderRadius: 4, backgroundColor: c.line, overflow: 'hidden' }}
          role="progressbar"
          accessibilityLabel={`${phase}, ${Math.round(progress * 100)} percent`}
          aria-valuenow={Math.round(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <Animated.View style={[{ height: 4, borderRadius: 4, backgroundColor: c.brand }, bar]} />
        </View>
      </View>
      <Text variant="micro" tone="faint" style={{ minWidth: 32, textAlign: 'right', textTransform: 'uppercase' }} maxFontSizeMultiplier={1.3}>
        {phase}
      </Text>
    </View>
  )
}

/** One onboarding screen: scrolling content in a centred column, the CTA pinned to the bottom. */
export function Step({ children, footer, center = false }: { children: ReactNode; footer?: ReactNode; center?: boolean }) {
  const insets = useSafeAreaInsets()
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingHorizontal: space.xl, paddingTop: space.lg, paddingBottom: space.xl }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={{ flexGrow: 1, width: '100%', maxWidth: maxColumnWidth, alignSelf: 'center', justifyContent: center ? 'center' : 'flex-start', gap: space.xl }}>{children}</View>
      </ScrollView>
      {footer ? <View style={{ paddingHorizontal: space.xl, paddingTop: space.md, paddingBottom: Math.max(insets.bottom, space.lg) + space.sm, width: '100%', maxWidth: maxColumnWidth + space.xl * 2, alignSelf: 'center', gap: space.sm }}>{footer}</View> : null}
    </KeyboardAvoidingView>
  )
}

/** Headline in Fraunces with one phrase picked out in sepia ink. */
export function Headline({ text, highlight, size = 'title' }: { text: string; highlight?: string; size?: 'title' | 'display' }) {
  const { c } = useTheme()
  const parts = useMemo(() => {
    if (!highlight) return null
    const i = text.indexOf(highlight)
    return i < 0 ? null : [text.slice(0, i), highlight, text.slice(i + highlight.length)]
  }, [text, highlight])
  return (
    <Text variant={size}>
      {parts ? (
        <>
          {parts[0]}
          {/* An inline span inside the heading, not a second heading. */}
          <Text variant={size} color={c.brand} role={undefined}>
            {parts[1]}
          </Text>
          {parts[2]}
        </>
      ) : (
        text
      )}
    </Text>
  )
}

export function Lead({ children }: { children: ReactNode }) {
  return (
    <Text tone="muted" style={{ fontSize: 17, lineHeight: 26 }}>
      {children}
    </Text>
  )
}

export function Cta(props: ButtonProps) {
  return <Button size="lg" {...props} />
}

export function SecondaryCta({ label, onPress }: { label: string; onPress: () => void }) {
  return <Button size="md" variant="ghost" label={label} onPress={onPress} />
}

/** A selectable answer row (single or multi select). Selection is ink, not the action green. */
export function Option({ label, detail, icon, selected, onPress, multi }: { label: string; detail?: string; icon?: keyof typeof Ionicons.glyphMap; selected: boolean; onPress: () => void; multi?: boolean }) {
  const { c } = useTheme()
  return (
    <Pressable
      role={multi ? 'checkbox' : 'radio'}
      accessibilityState={multi ? { checked: selected } : { selected }}
      aria-checked={selected}
      accessibilityLabel={detail ? `${label}. ${detail}` : label}
      onPress={() => {
        haptics.select()
        onPress()
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        minHeight: 56,
        paddingHorizontal: space.lg - (selected ? 1 : 0),
        paddingVertical: space.md,
        borderRadius: radius.md,
        borderWidth: selected ? 2 : 1,
        borderColor: selected ? c.ink : hovered ? c.lineStrong : c.line,
        backgroundColor: selected ? c.brandSoft : c.surface,
        transform: [{ scale: pressed ? 0.99 : 1 }],
      })}
    >
      {icon ? <Ionicons name={icon} size={20} color={selected ? c.ink : c.muted} /> : null}
      <View style={{ flex: 1 }}>
        <Text variant="bodyStrong">{label}</Text>
        {detail ? (
          <Text variant="caption" tone="muted">
            {detail}
          </Text>
        ) : null}
      </View>
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: multi ? 6 : 11,
          borderWidth: 2,
          borderColor: selected ? c.ink : c.lineStrong,
          backgroundColor: selected ? c.ink : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {selected ? <Ionicons name="checkmark" size={15} color={c.bg} /> : null}
      </View>
    </Pressable>
  )
}

/** Fades lines in one after another (the gut-punch reveal). */
export function Reveal({ delay, children }: { delay: number; children: ReactNode }) {
  const reduced = useReducedMotion()
  return <Animated.View entering={reduced ? FadeIn.duration(1) : FadeInDown.delay(delay).duration(450)}>{children}</Animated.View>
}

/** Counts a number up from zero. */
export function CountUp({ to, duration = 1400, delay = 0, format = (n: number) => n.toLocaleString('en-US'), variant = 'display', color }: { to: number; duration?: number; delay?: number; format?: (n: number) => string; variant?: 'display' | 'title' | 'number'; color?: string }) {
  const reduced = useReducedMotion()
  const [n, setN] = useState(reduced ? to : 0)
  useEffect(() => {
    if (reduced) return setN(to)
    let raf = 0
    let start = 0
    const timer = setTimeout(() => {
      const tick = (t: number) => {
        if (!start) start = t
        const p = Math.min(1, (t - start) / duration)
        setN(Math.round(to * (1 - Math.pow(1 - p, 3))))
        if (p < 1) raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    }, delay)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(raf)
    }
  }, [to, duration, delay, reduced])
  return (
    <Text variant={variant} color={color} style={{ fontVariant: ['tabular-nums'], fontSize: variant === 'display' ? 72 : undefined, lineHeight: variant === 'display' ? 78 : undefined, letterSpacing: -2 }} accessibilityLabel={format(to)}>
      {format(n)}
    </Text>
  )
}

/** Ink-splash confetti in the mascot's palette (docs/SEPIA.md), one drop of green. Skipped with reduced motion. */
export function Confetti({ active, count = 36 }: { active: boolean; count?: number }) {
  const reduced = useReducedMotion()
  const { width, height } = useLayout()
  const { c } = useTheme()
  const colors = ['#8A5A3B', '#C79A72', '#E9D3B4', '#F2B9A0', '#5A3A26', c.accent]
  const pieces = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        i,
        x: (Math.random() - 0.5) * Math.min(width, 700),
        y: height * (0.35 + Math.random() * 0.55),
        r: Math.random() * 720 - 360,
        delay: i * 18,
        color: colors[i % colors.length]!,
        w: 6 + Math.random() * 6,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [count, width, height],
  )
  if (!active || reduced) return null
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center' }} aria-hidden>
      {pieces.map((p) => (
        <Piece key={p.i} {...p} />
      ))}
    </View>
  )
}

function Piece({ x, y, r, delay, color, w }: { x: number; y: number; r: number; delay: number; color: string; w: number }) {
  const t = useSharedValue(0)
  useEffect(() => {
    t.value = withDelay(delay, withTiming(1, { duration: 1500 + Math.random() * 700, easing: Easing.out(Easing.quad) }))
  }, [t, delay])
  const style = useAnimatedStyle(() => ({
    opacity: 1 - t.value * t.value,
    transform: [{ translateX: x * t.value }, { translateY: 80 + y * t.value }, { rotate: `${r * t.value}deg` }],
  }))
  // Round drops, like ink, rather than paper strips.
  return <Animated.View style={[{ position: 'absolute', top: 0, width: w, height: w, borderRadius: w / 2, backgroundColor: color }, style]} />
}

/** A speech line from Sepia under the character. */
export function SepiaSays({ children }: { children: ReactNode }) {
  const { c } = useTheme()
  return (
    <View style={{ alignSelf: 'center', maxWidth: 340, backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space.lg, paddingVertical: space.md }}>
      <Text variant="callout" center>
        {children}
      </Text>
    </View>
  )
}
