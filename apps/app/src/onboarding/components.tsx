import { useEffect, type ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Ionicons from '@expo/vector-icons/Ionicons'
import Animated, { Easing, FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import { Button, type ButtonProps } from '../components/ui'
import { balanced, Text } from '../components/Text'
import { Sepia, type SepiaPose } from '../guide/Sepia'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { maxColumnWidth, space } from '../theme/tokens'

/** The column every step is set in, header included, so all edges line up. */
export const stepColumn = { width: '100%', maxWidth: maxColumnWidth + space.xl * 2, alignSelf: 'center', paddingHorizontal: space.xl } as const

/** Back, the phase name, and one thin rule that fills as setup goes on. */
export function ProgressHeader({ progress, phase, onBack }: { progress: number; phase: string; onBack?: () => void }) {
  const { c } = useTheme()
  const reduced = useReducedMotion()
  const w = useSharedValue(progress)
  useEffect(() => {
    w.value = reduced ? progress : withTiming(progress, { duration: 300, easing: Easing.inOut(Easing.ease) })
  }, [progress, w, reduced])
  const bar = useAnimatedStyle(() => ({ width: `${Math.round(w.value * 1000) / 10}%` }))
  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 48 }}>
        {onBack ? (
          <Pressable onPress={onBack} role="button" accessibilityLabel="Back" style={{ width: 44, height: 44, marginLeft: -12, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="arrow-back" size={20} color={c.ink} />
          </Pressable>
        ) : (
          <View />
        )}
        <Text variant="micro" tone="muted" maxFontSizeMultiplier={1.3}>
          {phase}
        </Text>
      </View>
      <View
        style={{ height: 2, backgroundColor: c.line }}
        role="progressbar"
        accessibilityLabel={`${phase}, ${Math.round(progress * 100)} percent`}
        aria-valuenow={Math.round(progress * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <Animated.View style={[{ height: 2, backgroundColor: c.brand }, bar]} />
      </View>
    </View>
  )
}

/**
 * One onboarding screen. Phones: scrolling content with the actions pinned at the bottom, in reach of a thumb. Wide
 * screens: the actions follow the content, side by side, as on the site.
 */
export function Step({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const insets = useSafeAreaInsets()
  const { wide } = useLayout()
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingTop: wide ? space.xxxl : space.xxl, paddingBottom: wide ? space.xxxl * 2 : space.xl }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={[stepColumn, { gap: space.xl }]}>
          {children}
          {wide && footer ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm, paddingTop: space.sm }}>{footer}</View> : null}
        </View>
      </ScrollView>
      {!wide && footer ? <View style={[stepColumn, { paddingTop: space.md, paddingBottom: Math.max(insets.bottom, space.lg) + space.sm, gap: space.sm }]}>{footer}</View> : null}
    </KeyboardAvoidingView>
  )
}

/** The question of the screen. `quiet` is a second line in faint ink, like the second line of the site's hero. */
export function Headline({ text, quiet, size = 'title' }: { text: string; quiet?: string; size?: 'title' | 'display' }) {
  return (
    <Text variant={size} style={balanced}>
      {text}
      {quiet ? (
        // An inline span inside the heading, not a second heading.
        <Text variant={size} tone="faint" role={undefined}>
          {'\n'}
          {quiet}
        </Text>
      ) : null}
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
  return <Button size="lg" variant="ghost" label={label} onPress={onPress} />
}

/** A quiet way to another page, like the site's arrow links. */
export function ArrowLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable role="link" accessibilityLabel={label} onPress={onPress} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
      {({ hovered }: { pressed: boolean; hovered?: boolean }) => (
        <Text variant="micro" style={{ fontSize: 13, lineHeight: 17, textDecorationLine: hovered ? 'underline' : 'none' }}>
          {label}  →
        </Text>
      )}
    </Pressable>
  )
}

/** The mark on a choice: a filled square or circle once it is taken. */
export function ChoiceMark({ on, multi }: { on: boolean; multi?: boolean }) {
  const { c } = useTheme()
  return (
    <View style={{ width: 20, height: 20, borderRadius: multi ? 4 : 10, borderWidth: 1.5, borderColor: on ? c.ink : c.lineStrong, backgroundColor: on && multi ? c.ink : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
      {on ? multi ? <Ionicons name="checkmark" size={14} color={c.bg} /> : <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.ink }} /> : null}
    </View>
  )
}

/** A selectable answer (single or multi select): one row of a list ruled by hairlines, not a box of its own. */
export function Option({ label, detail, icon, selected, onPress, multi, last }: { label: string; detail?: string; icon?: keyof typeof Ionicons.glyphMap; selected: boolean; onPress: () => void; multi?: boolean; last?: boolean }) {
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
        minHeight: 52,
        paddingVertical: space.sm,
        borderTopWidth: 1,
        borderBottomWidth: last ? 1 : 0,
        borderColor: c.line,
        backgroundColor: pressed || hovered ? c.sunken : 'transparent',
      })}
    >
      {icon ? <Ionicons name={icon} size={20} color={selected ? c.ink : c.muted} /> : null}
      <Text style={{ flex: 1, fontWeight: '500' }}>{label}</Text>
      {detail ? (
        <Text variant="micro" tone="faint" style={{ flexShrink: 1, textAlign: 'right' }}>
          {detail}
        </Text>
      ) : null}
      {/* A long list of places reads better without sixty empty circles: a single choice is marked once it is made. */}
      {multi || selected ? <ChoiceMark on={selected} multi={multi} /> : null}
    </Pressable>
  )
}

/** Facts as a ruled table: what it is on the left in Geist Mono, what it says on the right. */
export function Facts({ children }: { children: ReactNode }) {
  const { c } = useTheme()
  return <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>{children}</View>
}

export function Fact({ k, children }: { k: string; children: ReactNode }) {
  const { c } = useTheme()
  const { width } = useLayout()
  return (
    <View style={{ flexDirection: 'row', gap: space.md, paddingVertical: space.md + 2, borderTopWidth: 1, borderTopColor: c.line }}>
      <Text variant="micro" tone="faint" style={{ width: width < 480 ? 84 : 120, lineHeight: 22 }}>
        {k}
      </Text>
      <View style={{ flex: 1, gap: space.xs }}>{typeof children === 'string' ? <Text variant="callout">{children}</Text> : children}</View>
    </View>
  )
}

/** Fades lines in one after another: opacity only, no movement. */
export function Reveal({ delay, children }: { delay: number; children: ReactNode }) {
  const reduced = useReducedMotion()
  return <Animated.View entering={reduced ? FadeIn.duration(1) : FadeIn.delay(delay).duration(400)}>{children}</Animated.View>
}

/** Sepia beside a line of its own, above the heading. The same size and place on every screen that has it. */
export function Guide({ pose, children }: { pose: SepiaPose; children?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, marginLeft: -space.xs }}>
      <Sepia pose={pose} size={88} />
      {children ? (
        <Text variant="callout" tone="muted" style={{ flex: 1, maxWidth: 260 }}>
          {children}
        </Text>
      ) : null}
    </View>
  )
}
