import { createContext, forwardRef, useContext, useEffect, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, TextInput, View, type PressableProps, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import Animated, { FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated'
import type { Group } from '@sepia/contracts'
import { haptics } from '../lib/haptics'
import { dayLabel, GROUPS, shortDate, time } from '../lib/format'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { spoken } from '../lib/speak'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { faceOf, fonts, radius, space, type } from '../theme/tokens'
import { PlainWords, Text } from './Text'
import { Input } from './Input'

// The app's parts, after the site: type and hairlines do the work. A page is a run of <Section>s with <Row>s in them,
// not a stack of cards. Icons are for controls that need one (a menu arrow, a tick), never decoration beside a line.

export type IconName = keyof typeof Ionicons.glyphMap

/** Set by a filled surface (Notice), so a quiet button on it takes the page colour instead of vanishing. */
const OnFill = createContext(false)

/**
 * A hairline box, for the few things that are an object of their own: a letter, a listing, a dialog-like form. Parts of
 * a page are <Section>s, and boxes are never put inside boxes.
 */
export function Card({ children, style, padded = true }: { children: ReactNode; style?: StyleProp<ViewStyle>; padded?: boolean }) {
  const { c } = useTheme()
  return <View style={[{ backgroundColor: c.bg, borderColor: c.line, borderWidth: 1, borderRadius: radius.lg }, padded && { padding: space.lg }, style]}>{children}</View>
}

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
 * The site's buttons: flat, square-ish, labels in Geist Mono caps. They dim while
 * disabled (the onboarding "disabled until valid" CTA). `primary` is ink on paper (paper on ink in dark panels): the one
 * action on a screen. Secondary is a quiet paper-2 fill, ghost is a text button, danger is outlined in red. `sm` is
 * smaller in type and width only: every button is at least 44 tall. No haptics on a press: a phone answers what changed (a
 * switch, a choice, something sent), not every touch
 * (https://developer.apple.com/design/human-interface-guidelines/playing-haptics).
 */
export function Button({ label, variant = 'primary', icon, loading, size = 'md', disabled, onPress, style, hint, ...rest }: ButtonProps) {
  const { c } = useTheme()
  const onFill = useContext(OnFill)
  const plain = useContext(PlainWords)
  const off = disabled || loading
  const bg = { primary: c.accent, secondary: onFill ? c.bg : c.sunken, ghost: 'transparent', danger: 'transparent' }[variant]
  const hover = { primary: c.accentSoft, secondary: c.sunken2, ghost: onFill ? c.sunken2 : c.sunken, danger: c.dangerSoft }[variant]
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
      <Text variant="micro" color={fg} style={{ ...(plain ? { fontSize: 16, lineHeight: 20, fontWeight: '500' as const } : { fontSize: size === 'sm' ? 12 : 13, lineHeight: 17, letterSpacing: 0.13 }), opacity: inPlace ? 0 : 1, ...(NATIVE ? { textAlign: 'center' as const, flexShrink: 1 } : null) }} numberOfLines={large ? undefined : 2}>
        {label}
      </Text>
    </Pressable>
  )
}

/** The site's arrow link: mono caps and an arrow. Takes the person somewhere; a button does something. */
export function ArrowLink({ label, onPress, accessibilityLabel, style }: { label: string; onPress: () => void; accessibilityLabel?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable
      role="link"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={[{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }, style]}
    >
      {({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => (
        <Text variant="micro" style={{ fontSize: 13, lineHeight: 17, textDecorationLine: hovered || pressed ? 'underline' : 'none' }}>
          {label} →
        </Text>
      )}
    </Pressable>
  )
}

/** Buttons and links that belong together, on one line where there is room. */
export function Actions({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: space.sm }}>{children}</View>
}

/**
 * A part of a page: a hairline, the heading, then what belongs to it. On wide screens the heading stands in a column of
 * its own, as on the site; on a phone it sits above.
 */
export function Section({ title, note, right, children, stacked }: { title: string; note?: ReactNode; right?: ReactNode; children?: ReactNode; /** Heading above the content at every width (tables that need the room). */ stacked?: boolean }) {
  const { c } = useTheme()
  const { wide, large } = useLayout()
  const beside = wide && !stacked
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: space.lg, flexDirection: beside ? 'row' : 'column', columnGap: space.xxxl, rowGap: space.md }}>
      <View style={beside ? { width: 240 } : { flexDirection: large ? 'column' : 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: large ? space.xs : space.lg }}>
        <View style={{ flexShrink: 1, gap: space.xs }}>
          <Text variant="headline">{title}</Text>
          {typeof note === 'string' ? (
            <Text variant="caption" tone="muted">
              {note}
            </Text>
          ) : (
            note
          )}
        </View>
        {right ? <View style={beside || large ? undefined : { marginTop: -10 }}>{right}</View> : null}
      </View>
      <View style={[{ gap: space.md }, beside && { flex: 1, minWidth: 0 }]}>{children}</View>
    </View>
  )
}

/**
 * One line of a list: what it is, a quiet second line, and on the right a value, a control or an arrow. With `onPress`
 * the whole line is the link, or the button (`role`). `last` drops the hairline.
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
  last,
  selectable,
  children,
}: {
  label: string
  detail?: ReactNode
  /** Set in mono on the right: a date, a count, a state. */
  value?: string
  trailing?: ReactNode
  onPress?: () => void
  accessibilityLabel?: string
  role?: 'link' | 'button' | 'radio'
  /** For a `radio` line: is this the one picked. */
  checked?: boolean
  last?: boolean
  selectable?: boolean
  /** Under the text, inside the line: buttons, a disclosure. */
  children?: ReactNode
}) {
  const { c } = useTheme()
  // The arrow means "takes you somewhere". A line that answers, picks or unfolds has its word and no arrow.
  const goes = !!onPress && role === 'link'
  const { large } = useLayout()
  const body = (hot: boolean) => (
    <View style={{ gap: space.md, paddingVertical: space.md, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
      <View style={{ flexDirection: large && value ? 'column' : 'row', gap: large && value ? space.sm : space.lg, alignItems: 'flex-start' }}>
        <View style={{ flex: large && value ? undefined : 1, gap: 2 }}>
          <Text variant="bodyStrong" selectable={selectable} style={{ textDecorationLine: hot ? 'underline' : 'none' }}>
            {label}
          </Text>
          {typeof detail === 'string' ? (
            <Text variant="caption" tone="muted">
              {detail}
            </Text>
          ) : (
            detail
          )}
        </View>
        {value || goes ? (
          <Text variant="micro" tone={goes || !onPress ? 'muted' : 'ink'} style={[{ lineHeight: 24 }, !goes && onPress && role === 'button' ? { textDecorationLine: 'underline' } : null]}>
            {value}
            {goes ? `${value ? '  ' : ''}→` : ''}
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
  return <View style={{ marginVertical: -space.md }}>{children}</View>
}

/** Facts as the site prints them: a mono label and its value, a hairline between. */
export function Facts({ items, quiet }: { items: { k: string; v: ReactNode; tone?: 'danger' }[]; /** Fine print: smaller and muted, for an explanation someone opened. */ quiet?: boolean }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const plain = useContext(PlainWords)
  return (
    <View role="list">
      {items.map((x, i) => (
        <View key={x.k} role="listitem" style={{ flexDirection: large ? 'column' : 'row', alignItems: large ? 'flex-start' : 'baseline', gap: large ? space.xs : space.lg, paddingVertical: quiet ? space.sm : 10, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}>
          <Text variant="micro" tone="muted" style={large ? undefined : { width: quiet && !plain ? 84 : 112 }}>
            {x.k}
          </Text>
          {typeof x.v === 'string' ? (
            <Text variant={quiet ? 'caption' : 'callout'} tone={quiet ? 'muted' : 'ink'} style={large ? undefined : { flex: 1 }} color={x.tone === 'danger' ? c.danger : undefined}>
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
      <View aria-hidden style={{ width: 7, height: 1, marginTop: 11 * scale, backgroundColor: c.faint }} />
      <Text variant="callout" tone="muted" style={{ flex: 1 }}>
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

export function Dot({ group, size = 6, color }: { group?: Group; size?: number; color?: string }) {
  const { c } = useTheme()
  return <View aria-hidden style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color ?? (group ? c.group[group] : c.brand) }} />
}

/** A dot that breathes while something is under way. Still when motion is reduced. */
export function PulseDot({ color, on = true, size = 6 }: { color?: string; on?: boolean; size?: number }) {
  const { c } = useTheme()
  const reduced = useReducedMotion()
  const pulse = useSharedValue(1)
  useEffect(() => {
    pulse.value = on && !reduced ? withRepeat(withTiming(0.25, { duration: 700 }), -1, true) : 1
  }, [on, reduced, pulse])
  const style = useAnimatedStyle(() => ({ opacity: pulse.value }))
  return <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: color ?? c.brand }, style]} />
}

type Tone4 = 'neutral' | 'good' | 'warn' | 'bad'

/** A state: a dot in its colour and the words in mono. The words carry the meaning, so colour is never alone. */
function State({ color, label, lines }: { color: string; label: string; lines?: number }) {
  const { scale, large } = useLayout()
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignSelf: 'flex-start', maxWidth: '100%', flexShrink: 1 }}>
      <View style={{ height: 16 * scale, justifyContent: 'center' }}>
        <Dot color={color} />
      </View>
      <Text variant="micro" tone="muted" style={{ flexShrink: 1 }} numberOfLines={large ? undefined : lines}>
        {label}
      </Text>
    </View>
  )
}

/** One that waits for the person says only that: the API's label goes on to name the state behind it, which reads as if the agent were at work. */
export const standing = (group: Group, label: string) => (group === 'needs_you' ? 'Needs you' : label)

/** Where a request stands. */
export function Pill({ group, label }: { group: Group; label: string }) {
  const { c } = useTheme()
  return <State color={c.group[group]} label={standing(group, label)} lines={1} />
}

/** A result, in the tone it deserves. */
export function Chip({ label, tone = 'neutral' }: { label: string; tone?: Tone4 }) {
  const { c } = useTheme()
  return <State color={{ neutral: c.faint, good: c.group.removed, warn: c.brand, bad: c.danger }[tone]} label={label} />
}

/** Facts on one mono line: "Email  acxiom.com  req-1a2b3c4d". The reference is set in sepia, as everywhere. */
export function Meta({ items, reference }: { items: (string | null | undefined | false)[]; reference?: string }) {
  const { c } = useTheme()
  // Pieces wrap whole, so a reference is never broken over two lines.
  const words = items.filter(Boolean) as string[]
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg }}>
      {words.map((w) => (
        <Text key={w} variant="mono" tone="muted" selectable>
          {w}
        </Text>
      ))}
      {reference ? (
        <Text variant="mono" color={c.brand} selectable>
          {reference}
        </Text>
      ) : null}
    </View>
  )
}

/** A small mono tag, for the rare word that has to stand out in a line: "Your plan", "Coming soon". */
export function Badge({ label }: { label: string }) {
  const { c } = useTheme()
  return (
    <View style={{ borderRadius: 3, paddingHorizontal: 6, paddingVertical: 1, backgroundColor: c.sunken, alignSelf: 'flex-start' }}>
      <Text variant="micro" tone="muted" maxFontSizeMultiplier={1.4}>
        {label}
      </Text>
    </View>
  )
}

/** One bar split by group, in the dashboard's fixed group order. The counts stand next to it as text. */
export function StackBar({ counts, height = 12 }: { counts: Partial<Record<Group, number>>; height?: number }) {
  const { c } = useTheme()
  const groups = GROUPS.filter((g) => counts[g.id])
  if (!groups.length) return <View style={{ height, borderRadius: 2, backgroundColor: c.sunken }} />
  return (
    <View role="img" style={{ flexDirection: 'row', height, gap: 2, borderRadius: 2, overflow: 'hidden' }} accessibilityLabel={groups.map((g) => `${g.label} ${counts[g.id]}`).join(', ')}>
      {groups.map((g) => (
        <View key={g.id} style={{ flex: counts[g.id], minWidth: 3, backgroundColor: c.group[g.id] }} />
      ))}
    </View>
  )
}

export function SectionTitle({ title, note, right }: { title: string; note?: string; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: space.lg, marginBottom: space.md }}>
      <View style={{ flexShrink: 1 }}>
        <Text variant="headline">{title}</Text>
        {note ? (
          <Text variant="caption" tone="muted" style={{ marginTop: 2 }}>
            {note}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  )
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
      <Text variant={ruled ? 'callout' : 'micro'} tone={ruled ? 'ink' : 'muted'} nativeID={`${id}-label`} style={ruled ? { fontWeight: '500' } : undefined}>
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
            borderRadius: radius.md,
            paddingHorizontal: space.lg - (focused ? 1 : 0),
            minHeight: 52,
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
        <Text variant="caption" tone="danger" role="alert">
          {error}
        </Text>
      ) : help ? (
        <Text variant="caption" tone="muted">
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

/** A small segmented choice (radio group). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const { c } = useTheme()
  return (
    <View role="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', padding: 3, borderRadius: radius.md, backgroundColor: c.sunken, alignSelf: 'flex-start', flexWrap: 'wrap' }}>
      {options.map((o) => {
        const on = o.id === value
        return (
          <Pressable
            key={o.id}
            role="radio"
            aria-checked={on}
            accessibilityState={{ selected: on }}
            onPress={() => {
              haptics.select()
              onChange(o.id)
            }}
            style={{ paddingHorizontal: space.lg, minHeight: 44, justifyContent: 'center', borderRadius: radius.sm, backgroundColor: on ? c.bg : 'transparent' }}
          >
            <Text variant="micro" tone={on ? 'ink' : 'muted'}>
              {o.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

/** On or off. The app's own switch: the platform's is a round, shadowed thing that belongs to another design. */
export function Toggle({ value, onChange, disabled, label }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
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
      style={{ width: 48, height: 44, marginVertical: -10, justifyContent: 'center', opacity: disabled ? 0.42 : 1 }}
    >
      <View style={{ width: 48, height: 26, borderRadius: radius.sm, padding: 3, backgroundColor: value ? c.ink : c.bg, borderWidth: 1, borderColor: value ? c.ink : c.muted, alignItems: value ? 'flex-end' : 'flex-start' }}>
        <View style={{ width: 20, height: 18, borderRadius: 2, backgroundColor: value ? c.bg : c.muted }} />
      </View>
    </Pressable>
  )
}

export function Divider() {
  const { c } = useTheme()
  return <View style={{ height: 1, backgroundColor: c.line }} />
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  const { c } = useTheme()
  const motion = useMotion()
  return (
    // On a phone the words wait a moment: most answers are there sooner, and a word that flashes by only worries.
    <Animated.View entering={NATIVE ? motion(FadeIn.delay(350).duration(200)) : undefined} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: 10, backgroundColor: c.bg }} accessible={NATIVE || undefined} accessibilityLabel={label} role="progressbar">
      <PulseDot />
      <Text variant="micro" tone="muted">
        {label}
      </Text>
    </Animated.View>
  )
}

/** Something is under way inside a page. Phones: the breathing dot and the words. Browsers: the browser's own sign. */
export function Busy({ label }: { label: string }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: NATIVE ? 10 : space.md, alignSelf: 'flex-start', minHeight: NATIVE ? 24 : undefined }} accessible={NATIVE || undefined} role="progressbar" accessibilityLabel={label}>
      {NATIVE ? <PulseDot /> : <ActivityIndicator color={c.brand} />}
      {NATIVE ? (
        <Text variant="callout" tone="muted" style={{ flexShrink: 1 }}>
          {label}
        </Text>
      ) : null}
    </View>
  )
}

/** `since`: when what the page still shows was loaded. A phone then says that it is old, not that there is nothing. */
export function ErrorState({ error, onRetry, since }: { error: unknown; onRetry?: () => void; since?: number }) {
  const message = error instanceof Error ? error.message : 'Something went wrong.'
  return (
    <Notice tone="danger" action={onRetry ? <Button label="Try again" variant="secondary" size="sm" onPress={onRetry} style={{ alignSelf: 'flex-start' }} /> : undefined}>
      <Text variant="bodyStrong">{NATIVE && since ? `This is from ${dayLabel(since) === 'Today' ? time(since) : `${shortDate(since)}, ${time(since)}`}` : "Couldn't load this"}</Text>
      <Text variant="callout" tone="muted">
        {message}
      </Text>
    </Notice>
  )
}

/** Plain words, also when written as "text {value} text" (which React hands over as a list of pieces). */
const isText = (node: ReactNode): boolean => typeof node === 'string' || typeof node === 'number' || (Array.isArray(node) && node.every((x) => x == null || typeof x === 'boolean' || isText(x)))

/**
 * An inline notice, on paper-2 with a dot in its tone: sepia for a note or a warning, red for a failure. Text given
 * directly is set in the app's type, never left bare. (`icon` is accepted and not drawn: the dot says it.)
 */
export function Notice({ children, tone = 'brand', action }: { children: ReactNode; icon?: IconName; tone?: 'brand' | 'warn' | 'danger'; action?: ReactNode }) {
  const { c } = useTheme()
  const { scale } = useLayout()
  return (
    <OnFill.Provider value>
      <View style={{ flexDirection: 'row', gap: 10, padding: space.lg, borderRadius: radius.md, backgroundColor: c.sunken }} role={tone === 'danger' ? 'alert' : undefined}>
        <View style={{ height: 22 * scale, justifyContent: 'center' }}>
          <Dot color={tone === 'danger' ? c.danger : c.brand} />
        </View>
        <View style={{ flex: 1, gap: space.md }}>
          <View style={{ gap: space.xs }}>{isText(children) ? <Text variant="callout">{children}</Text> : children}</View>
          {action}
        </View>
      </View>
    </OnFill.Provider>
  )
}
