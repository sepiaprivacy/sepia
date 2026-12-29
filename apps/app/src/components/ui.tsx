import { createContext, forwardRef, useContext, useEffect, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, TextInput, View, type PressableProps, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import Animated, { FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated'
import { haptics } from '../lib/haptics'
import { dayLabel, shortDate, time } from '../lib/format'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { spoken } from '../lib/speak'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { faceOf, fonts, radius, space, type, type Palette } from '../theme/tokens'
import { Text } from './Text'
import { Input } from './Input'

// The app's parts. Words, weight and room do the work: no rules between things, no boxes on paper, no capitals, no dots. A line on
// paper means one thing: something that can be filled in. Icons are for controls that need one (a tick), never decoration.

export type IconName = keyof typeof Ionicons.glyphMap

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  label: string
  variant?: ButtonVariant
  icon?: IconName
  loading?: boolean
  size?: 'md' | 'lg' | 'sm'
  style?: StyleProp<ViewStyle>
  /** Accessible hint read after the label. */
  hint?: string
}

/**
 * Flat, with 4 at the corners, in words. `primary` is ink on paper (paper on ink on a panel): one on a side of a screen. Secondary is
 * a quiet fill, ghost only words, danger outlined in red. Every button is at least 44 tall. No haptics on a press: a phone answers
 * what changed (a choice, something sent), not every touch (https://developer.apple.com/design/human-interface-guidelines/playing-haptics).
 */
export function Button({ label, variant = 'primary', icon, loading, size = 'md', disabled, onPress, style, hint, ...rest }: ButtonProps) {
  const { c } = useTheme()
  const off = disabled || loading
  const bg = { primary: c.accent, secondary: c.sunken, ghost: 'transparent', danger: 'transparent' }[variant]
  const hover = { primary: c.accentSoft, secondary: c.sunken2, ghost: c.sunken, danger: c.dangerSoft }[variant]
  const fg = { primary: c.accentInk, secondary: c.ink, ghost: c.ink, danger: c.danger }[variant]
  const height = size === 'lg' ? 52 : size === 'sm' ? 44 : 48
  const { large } = useLayout()
  // On a phone the button keeps its size while it works: its words give way to the sign, and nothing beside it moves.
  const inPlace = !!loading && NATIVE
  return (
    <Pressable
      role="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      aria-disabled={!!off}
      disabled={off}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        {
          minHeight: height,
          paddingHorizontal: size === 'sm' ? 14 : 20,
          paddingVertical: large ? space.sm : 0,
          borderRadius: radius.sm,
          backgroundColor: (hovered || pressed) && !off ? hover : bg,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: 10,
          borderWidth: variant === 'danger' ? 1 : 0,
          borderColor: c.danger,
          opacity: off && !loading ? 0.42 : 1,
        },
        style,
      ]}
      {...rest}
    >
      {inPlace ? <ActivityIndicator size="small" color={fg} style={{ position: 'absolute' }} /> : null}
      {loading && !NATIVE ? <ActivityIndicator size="small" color={fg} /> : icon ? <Ionicons name={icon} size={size === 'sm' ? 15 : 17} color={fg} /> : null}
      <Text color={fg} style={{ fontSize: 16, lineHeight: 20, fontWeight: '500', opacity: inPlace ? 0 : 1, ...(NATIVE ? { textAlign: 'center' as const, flexShrink: 1 } : null) }} numberOfLines={large ? undefined : 2}>
        {label}
      </Text>
    </Pressable>
  )
}

/** The line under words that can be pressed: quiet, and full when somebody points at them. */
export const underline = (c: Palette, hot: boolean): TextStyle => ({ textDecorationLine: 'underline', ...(NATIVE ? null : ({ textDecorationColor: hot ? c.ink : c.lineStrong, textUnderlineOffset: 4, textDecorationThickness: 1 } as object)) })

/** Words that can be pressed. `link` takes the person somewhere, `button` does something here. */
export function Link({ label, says, onPress, role = 'link', expanded, quiet, disabled, busy, style }: { label: string; /** For a screen reader, where the words alone are not enough. */ says?: string; onPress: () => void; role?: 'button' | 'link'; expanded?: boolean; quiet?: boolean; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme()
  return (
    <Pressable role={role} aria-expanded={expanded} aria-busy={busy} disabled={disabled} accessibilityLabel={says ?? label} onPress={onPress} style={[{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', opacity: disabled ? 0.5 : 1 }, style]}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <Text tone={quiet && !pressed && !hovered ? 'muted' : 'ink'} style={underline(c, pressed || !!hovered)}>
          {label}
        </Text>
      )}
    </Pressable>
  )
}

/** Buttons and links that belong together, on one line where there is room. */
export function Actions({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 22, rowGap: space.sm }}>{children}</View>
}

/** A part of a page: its heading, then what belongs to it. Room keeps the parts apart. */
export function Section({ title, note, right, children }: { title: string; note?: ReactNode; right?: ReactNode; children?: ReactNode }) {
  const { large } = useLayout()
  return (
    <View style={{ gap: space.md }}>
      <View style={{ flexDirection: large ? 'column' : 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: large ? space.xs : space.lg }}>
        <View style={{ flexShrink: 1, gap: space.xs }}>
          {title ? (
            <Text variant="heading" aria-level={2}>
              {title}
            </Text>
          ) : null}
          {typeof note === 'string' ? <Text tone="muted">{note}</Text> : note}
        </View>
        {right}
      </View>
      {children}
    </View>
  )
}

/**
 * One line of a list: what it is, a quiet second line, and on the right what can be done, as underlined words, or a value. With
 * `onPress` the whole line is the link, or the button (`role`).
 */
export function Row({
  label,
  detail,
  value,
  trailing,
  onPress,
  accessibilityLabel,
  role = 'link',
  checked,
  selectable,
  children,
}: {
  label: string
  detail?: ReactNode
  /** On the right: "Change", a date, a state. */
  value?: string
  trailing?: ReactNode
  onPress?: () => void
  accessibilityLabel?: string
  role?: 'link' | 'button' | 'radio'
  /** For a `radio` line: is this the one picked. */
  checked?: boolean
  selectable?: boolean
  /** Under the text, inside the line: buttons, a disclosure. */
  children?: ReactNode
}) {
  const { c } = useTheme()
  const { large } = useLayout()
  const body = (hot: boolean) => (
    <View style={{ gap: space.md, paddingVertical: 10 }}>
      <View style={{ flexDirection: large ? 'column' : 'row', gap: large ? space.sm : space.xl, alignItems: 'flex-start' }}>
        <View style={{ flex: large ? undefined : 1, gap: 3 }}>
          <Text variant="item" selectable={selectable} style={{ textDecorationLine: hot && !value ? 'underline' : 'none' }}>
            {label}
          </Text>
          {typeof detail === 'string' ? (
            <Text variant="small" tone="muted">
              {detail}
            </Text>
          ) : (
            detail
          )}
        </View>
        {value ? (
          <Text tone={onPress ? 'ink' : 'muted'} style={onPress && role !== 'radio' ? underline(c, hot) : undefined}>
            {value}
          </Text>
        ) : null}
        {trailing}
      </View>
      {children}
    </View>
  )
  if (!onPress) return body(false)
  return (
    <Pressable
      role={role}
      {...(role === 'radio' ? { 'aria-checked': !!checked, accessibilityState: { checked: !!checked } } : {})}
      accessibilityLabel={accessibilityLabel ?? (NATIVE ? spoken([label, value, typeof detail === 'string' ? detail : null].filter(Boolean).join('. ')) : typeof detail === 'string' ? `${label}. ${detail}` : label)}
      onPress={onPress}
    >
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => body(pressed || !!hovered)}
    </Pressable>
  )
}

/** A run of rows. The first and the last bring their own padding, so the list sits flush with what is around it. */
export function Rows({ children }: { children: ReactNode }) {
  return <View style={{ marginVertical: -10 }}>{children}</View>
}

/** Facts: what it is, and its value beside it. */
export function Facts({ items, quiet }: { items: { k: string; v: ReactNode; tone?: 'danger' }[]; /** Fine print: muted, for an explanation someone opened. */ quiet?: boolean }) {
  const { c } = useTheme()
  const { large } = useLayout()
  return (
    <View role="list" style={{ gap: 9 }}>
      {items.map((x) => (
        <View key={x.k} role="listitem" style={{ flexDirection: large ? 'column' : 'row', alignItems: large ? 'flex-start' : 'baseline', gap: large ? space.xs : space.lg }}>
          <Text variant="small" tone="muted" style={large ? undefined : { width: 108 }}>
            {x.k}
          </Text>
          {typeof x.v === 'string' ? (
            <Text variant="small" tone={quiet ? 'muted' : 'ink'} style={large ? undefined : { flex: 1 }} color={x.tone === 'danger' ? c.danger : undefined}>
              {x.v}
            </Text>
          ) : (
            <View style={large ? undefined : { flex: 1 }}>{x.v}</View>
          )}
        </View>
      ))}
    </View>
  )
}

/** One line of a plain list: the site's short dash, then the words. */
export function Dash({ children }: { children: ReactNode }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  return (
    <View style={{ flexDirection: 'row', gap: 10 }} role="listitem">
      <View aria-hidden style={{ width: 7, height: 1, marginTop: 12 * scale, backgroundColor: c.faint }} />
      <Text tone="muted" style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  )
}

export function Dashes({ items }: { items: string[] }) {
  return (
    <View style={{ gap: 10 }} role="list">
      {items.map((x) => (
        <Dash key={x}>{x}</Dash>
      ))}
    </View>
  )
}

/** The one thing that moves: a caret after what is being done at this moment. It stands still when motion is reduced. */
export function Caret() {
  const { c } = useTheme()
  const { scale } = useLayout()
  const still = useReducedMotion()
  const at = useSharedValue(1)
  useEffect(() => {
    const step = { duration: 0 }
    at.value = still ? 1 : withRepeat(withSequence(withTiming(1, step), withDelay(600, withTiming(0, step)), withDelay(600, withTiming(0, step))), -1)
  }, [still, at])
  const style = useAnimatedStyle(() => ({ opacity: at.value }))
  return <Animated.View aria-hidden style={[{ width: 8 * scale, height: 17 * scale, marginLeft: 4, backgroundColor: c.brand }, NATIVE ? { transform: [{ translateY: 3 }] } : ({ display: 'inline-block', verticalAlign: '-0.17em' } as object), style]} />
}

let fieldSeq = 0

/**
 * Set by the frame of sign-up and setup (src/ink/Frame.tsx): a field there is one ruled line to write on, the line the
 * site signs its letters on, and not a box.
 */
export const RuledFields = createContext(false)

/** Text in a field. Without a line height on phones: iOS puts a field's text at the foot of a tall line, so it slid down at large text sizes. */
export const inputType: TextStyle = NATIVE ? { ...type.body, lineHeight: undefined } : type.body

/** Web only: react-native-web passes it through; native ignores it. */
export const NO_OUTLINE = { outlineStyle: 'none' } as object

export const Field = forwardRef<ComponentRef<typeof TextInput>, TextInputProps & { label: string; error?: string | null; help?: string; dark?: boolean }>(function Field({ label, error, help, style, onFocus, onBlur, ...rest }, ref) {
  const { c } = useTheme()
  const [focused, setFocused] = useState(false)
  const [id] = useState(() => `field-${++fieldSeq}`)
  const ruled = useContext(RuledFields)
  return (
    <View style={{ gap: 6 }}>
      <Text variant="small" tone={ruled ? 'ink' : 'muted'} nativeID={`${id}-label`} style={ruled ? { fontWeight: '500' } : undefined}>
        {label}
      </Text>
      <Input
        ref={ref}
        accessibilityLabel={label}
        aria-labelledby={`${id}-label`}
        aria-invalid={!!error}
        placeholderTextColor={c.faint}
        onFocus={(e) => {
          setFocused(true)
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setFocused(false)
          onBlur?.(e)
        }}
        style={[
          inputType,
          {
            fontFamily: faceOf(fonts.regular, !NATIVE),
            fontWeight: 'normal',
            color: c.ink,
            backgroundColor: c.bg,
            borderColor: error ? c.danger : focused ? c.brand : c.lineStrong,
            borderWidth: focused ? 2 : 1,
            borderRadius: radius.sm,
            paddingHorizontal: 14 - (focused ? 1 : 0),
            minHeight: 48,
            fontSize: 17,
          },
          ruled && { fontSize: 22, letterSpacing: -0.4, lineHeight: undefined, borderWidth: 0, borderBottomWidth: focused ? 2 : 1, borderColor: error ? c.danger : focused ? c.brand : c.ink, borderRadius: 0, backgroundColor: 'transparent', paddingHorizontal: 0, paddingBottom: focused ? 0 : 1 },
          // The border already shows focus, in sepia like every other control: no second ring from the browser.
          NO_OUTLINE,
          style,
        ]}
        {...(ruled ? { maxFontSizeMultiplier: 1.6 } : null)}
        {...rest}
      />
      {error ? (
        <Text variant="small" tone="danger" role="alert">
          {error}
        </Text>
      ) : help ? (
        <Text variant="small" tone="muted">
          {help}
        </Text>
      ) : null}
    </View>
  )
})

/** A labelled checkbox; the whole row is the target. */
export const Checkbox = forwardRef<ComponentRef<typeof Pressable>, { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; label?: string }>(function Checkbox({ checked, onChange, children, label }, ref) {
  const { c } = useTheme()
  const { scale } = useLayout()
  return (
    <Pressable
      ref={ref}
      role="checkbox"
      aria-checked={checked}
      accessibilityState={{ checked }}
      accessibilityLabel={label}
      onPress={() => {
        haptics.select()
        onChange(!checked)
      }}
      style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start', minHeight: 44 }}
    >
      <View style={{ width: 22, height: 22, borderRadius: radius.sm, borderWidth: 1.5, borderColor: checked ? c.ink : c.lineStrong, backgroundColor: checked ? c.ink : c.surface, alignItems: 'center', justifyContent: 'center', marginTop: 1 + 11 * (scale - 1) }}>
        {checked ? <Ionicons name="checkmark" size={16} color={c.bg} /> : null}
      </View>
      <View style={{ flex: 1 }}>{children}</View>
    </Pressable>
  )
})

/** One of a few, as words in a row: the one that is on is darker and underlined. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  return (
    <View role="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', columnGap: wide ? 22 : 16, flexWrap: 'wrap' }}>
      {options.map((o) => {
        const on = o.id === value
        return (
          <Pressable
            key={o.id}
            role="radio"
            aria-checked={on}
            accessibilityState={{ selected: on, checked: on }}
            accessibilityLabel={o.label}
            onPress={() => {
              if (on) return
              haptics.select()
              onChange(o.id)
            }}
            style={{ minHeight: 44, justifyContent: 'center' }}
          >
            {({ hovered }: { pressed: boolean; hovered?: boolean }) => (
              <Text tone={on || hovered ? 'ink' : 'muted'} style={on ? { fontWeight: '500', textDecorationLine: 'underline', ...(NATIVE ? null : ({ textDecorationThickness: 2, textUnderlineOffset: 6, textDecorationColor: c.ink } as object)) } : undefined}>
                {o.label}
              </Text>
            )}
          </Pressable>
        )
      })}
    </View>
  )
}

/** On or off, as the word for what a press does. What it is now stands in the line beside it. */
export function Toggle({ value, onChange, disabled, label, words = ['Turn on', 'Turn off'] }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; words?: [on: string, off: string] }) {
  const { c } = useTheme()
  return (
    <Pressable
      role="switch"
      aria-checked={value}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={() => {
        haptics.select()
        onChange(!value)
      }}
      style={{ minHeight: 44, marginVertical: -10, justifyContent: 'center', opacity: disabled ? 0.42 : 1 }}
    >
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => <Text style={underline(c, pressed || !!hovered)}>{words[value ? 1 : 0]}</Text>}
    </Pressable>
  )
}

/** The page before it is known what stands on it. */
export function Loading({ label = 'One moment.' }: { label?: string }) {
  const { c } = useTheme()
  const motion = useMotion()
  return (
    // The words wait a moment: most answers are there sooner, and a word that flashes by only worries.
    <Animated.View entering={motion(FadeIn.delay(350).duration(200))} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, backgroundColor: c.bg }} accessible={NATIVE || undefined} accessibilityLabel={label} role="progressbar">
      <Text tone="muted">{label}</Text>
    </Animated.View>
  )
}

/** Something is under way inside a page: its words, and the caret. */
export function Busy({ label }: { label: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', minHeight: 24 }} accessible={NATIVE || undefined} role="progressbar" accessibilityLabel={label}>
      <Text tone="muted" style={{ flexShrink: 1 }}>
        {label}
      </Text>
      <Caret />
    </View>
  )
}

/** `since`: when what the page still shows was loaded. It then says that it is old, not that there is nothing. */
export function ErrorState({ error, onRetry, since }: { error: unknown; onRetry?: () => void; since?: number }) {
  const message = error instanceof Error ? error.message : 'Something went wrong.'
  return (
    <View role="alert" style={{ gap: space.xs }}>
      <Text>{since ? `We could not refresh this. It is from ${dayLabel(since) === 'Today' ? time(since) : `${shortDate(since)}, ${time(since)}`}.` : 'We could not load this.'}</Text>
      <Text variant="small" tone="muted">
        {message}
      </Text>
      {onRetry ? <Link role="button" label="Try again" onPress={onRetry} /> : null}
    </View>
  )
}

/** Plain words, also when written as "text {value} text" (which React hands over as a list of pieces). */
const isText = (node: ReactNode): boolean => typeof node === 'string' || typeof node === 'number' || (Array.isArray(node) && node.every((x) => x == null || typeof x === 'boolean' || isText(x)))

/** Something to know before going on, in words. Red only when something failed. Text given directly is set in the app's type. */
export function Notice({ children, tone = 'brand', action }: { children: ReactNode; tone?: 'brand' | 'warn' | 'danger'; action?: ReactNode }) {
  return (
    <View style={{ gap: space.md }} role={tone === 'danger' ? 'alert' : undefined}>
      <View style={{ gap: space.xs }}>{isText(children) ? <Text tone={tone === 'danger' ? 'danger' : 'ink'}>{children}</Text> : children}</View>
      {action}
    </View>
  )
}
