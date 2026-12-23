import { forwardRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View, type PressableProps, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import Svg, { Circle } from 'react-native-svg'
import type { Group } from '@sepia/contracts'
import { haptics } from '../lib/haptics'
import { GROUPS } from '../lib/format'
import { useTheme } from '../theme/ThemeProvider'
import { fonts, radius, space, type } from '../theme/tokens'
import { Text } from './Text'

export type IconName = keyof typeof Ionicons.glyphMap

export function Icon({ name, size = 20, color, label }: { name: IconName; size?: number; color?: string; label?: string }) {
  const { c } = useTheme()
  return <Ionicons name={name} size={size} color={color ?? c.ink} accessibilityLabel={label} accessibilityElementsHidden={!label} importantForAccessibility={label ? 'yes' : 'no-hide-descendants'} />
}

export function Card({ children, style, padded = true }: { children: ReactNode; style?: StyleProp<ViewStyle>; padded?: boolean }) {
  const { c } = useTheme()
  return <View style={[{ backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: radius.lg }, padded && { padding: space.lg }, style]}>{children}</View>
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
 * The site's buttons: flat, square-ish, labels in Geist Mono caps. Buttons give a light haptic tap and dim while
 * disabled (the onboarding "disabled until valid" CTA). `primary` is ink on paper (paper on ink in dark panels): the one
 * action on a screen. Secondary is a quiet paper-2 fill, ghost is a text button, danger is outlined in red.
 */
export function Button({ label, variant = 'primary', icon, loading, size = 'md', disabled, onPress, style, hint, ...rest }: ButtonProps) {
  const { c } = useTheme()
  const off = disabled || loading
  const bg = { primary: c.accent, secondary: c.sunken, ghost: 'transparent', danger: 'transparent' }[variant]
  const hover = { primary: c.accentSoft, secondary: c.sunken2, ghost: c.sunken, danger: c.dangerSoft }[variant]
  const fg = { primary: c.accentInk, secondary: c.ink, ghost: c.ink, danger: c.danger }[variant]
  const height = size === 'lg' ? 52 : size === 'sm' ? 36 : 48
  return (
    <Pressable
      role="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      aria-disabled={!!off}
      disabled={off}
      onPress={(e) => {
        haptics.tap()
        onPress?.(e)
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        {
          minHeight: height,
          paddingHorizontal: size === 'sm' ? 14 : 20,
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
      {loading ? <ActivityIndicator color={fg} /> : icon ? <Ionicons name={icon} size={size === 'sm' ? 15 : 17} color={fg} /> : null}
      <Text variant="micro" color={fg} style={{ fontSize: size === 'sm' ? 12 : 13, lineHeight: 17, letterSpacing: 0.13 }} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  )
}

export function Dot({ group, size = 8 }: { group: Group; size?: number }) {
  const { c } = useTheme()
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.group[group] }} />
}

export function Pill({ group, label }: { group: Group; label: string }) {
  const { c } = useTheme()
  const color = c.group[group]
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: color + (c.scheme === 'dark' ? '26' : '17'), alignSelf: 'flex-start' }}>
      <Dot group={group} size={7} />
      <Text variant="caption" color={color} style={{ fontWeight: '600' }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

export function Chip({ label, icon, tone = 'neutral' }: { label: string; icon?: IconName; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const { c } = useTheme()
  const color = { neutral: c.muted, good: c.group.removed, warn: c.warn, bad: c.danger }[tone]
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: c.line, paddingHorizontal: 10, minHeight: 28, backgroundColor: c.surface, alignSelf: 'flex-start', maxWidth: '100%' }}>
      {icon ? <Ionicons name={icon} size={13} color={color} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />}
      <Text variant="caption" tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </View>
  )
}

/** Small uppercase label: roles, statuses. */
export function Badge({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'brand' | 'warn' | 'good' }) {
  const { c } = useTheme()
  const fg = { neutral: c.muted, brand: c.brand, warn: c.warn, good: c.group.removed }[tone]
  const bg = { neutral: c.sunken, brand: c.brandSoft, warn: c.sunken, good: c.sunken }[tone]
  return (
    <View style={{ borderRadius: radius.sm, paddingHorizontal: 7, paddingVertical: 2, backgroundColor: bg, alignSelf: 'flex-start' }}>
      <Text variant="micro" color={fg} style={{ textTransform: 'uppercase' }} maxFontSizeMultiplier={1.4}>
        {label}
      </Text>
    </View>
  )
}

/** A round initial, for people. */
export function Avatar({ name, size = 40, dependent }: { name: string; size?: number; dependent?: boolean }) {
  const { c } = useTheme()
  const initial = (name.trim()[0] ?? '?').toUpperCase()
  return (
    <View aria-hidden style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: dependent ? c.brandSoft : c.sunken, borderWidth: 1, borderColor: c.line, alignItems: 'center', justifyContent: 'center' }}>
      <Text variant="headline" color={dependent ? c.brand : c.ink} style={{ fontSize: size * 0.44, lineHeight: size * 0.56 }} maxFontSizeMultiplier={1}>
        {initial}
      </Text>
    </View>
  )
}

/** Progress ring: share of contacted brokers that are now removed. */
export function Ring({ value, total, size = 132, stroke = 10, children }: { value: number; total: number; size?: number; stroke?: number; children?: ReactNode }) {
  const { c } = useTheme()
  const r = (size - stroke) / 2
  const circ = 2 * Math.PI * r
  const share = total ? Math.min(1, value / total) : 0
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}>
        <Circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={c.sunken} strokeWidth={stroke} />
        <Circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={c.group.removed} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${circ} ${circ}`} strokeDashoffset={circ * (1 - share)} />
      </Svg>
      {children}
    </View>
  )
}

/** One bar split by group, in the dashboard's fixed group order. */
export function StackBar({ counts, height = 10, onPick }: { counts: Partial<Record<Group, number>>; height?: number; onPick?: (g: Group) => void }) {
  const { c } = useTheme()
  const total = GROUPS.reduce((n, g) => n + (counts[g.id] ?? 0), 0)
  if (!total) return <View style={{ height, borderRadius: height, backgroundColor: c.sunken }} />
  return (
    <View style={{ flexDirection: 'row', height, gap: 2, borderRadius: height, overflow: 'hidden' }} accessibilityLabel={GROUPS.filter((g) => counts[g.id]).map((g) => `${g.label} ${counts[g.id]}`).join(', ')}>
      {GROUPS.filter((g) => counts[g.id]).map((g) => (
        <Pressable key={g.id} onPress={onPress(onPick, g.id)} style={{ flex: counts[g.id], minWidth: 4, backgroundColor: c.group[g.id] }} accessibilityLabel={`${g.label}: ${counts[g.id]}`} role="button" />
      ))}
    </View>
  )
}
const onPress = (fn: ((g: Group) => void) | undefined, g: Group) => (fn ? () => fn(g) : undefined)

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

export const Field = forwardRef<ComponentRef<typeof TextInput>, TextInputProps & { label: string; error?: string | null; help?: string; dark?: boolean }>(function Field({ label, error, help, style, onFocus, onBlur, ...rest }, ref) {
  const { c } = useTheme()
  const [focused, setFocused] = useState(false)
  const [id] = useState(() => `field-${++fieldSeq}`)
  return (
    <View style={{ gap: 6 }}>
      <Text variant="micro" tone="muted" nativeID={`${id}-label`}>
        {label}
      </Text>
      <TextInput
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
          type.body,
          {
            fontFamily: fonts.regular,
            fontWeight: 'normal',
            color: c.ink,
            backgroundColor: c.surface,
            borderColor: error ? c.danger : focused ? c.ink : c.lineStrong,
            borderWidth: focused ? 2 : 1,
            borderRadius: radius.md,
            paddingHorizontal: space.lg - (focused ? 1 : 0),
            minHeight: 52,
            fontSize: 17,
          },
          style,
        ]}
        {...rest}
      />
      {error ? (
        <Text variant="caption" tone="danger" role="alert">
          {error}
        </Text>
      ) : help ? (
        <Text variant="caption" tone="faint">
          {help}
        </Text>
      ) : null}
    </View>
  )
})

/** A labelled checkbox; the whole row is the target. */
export function Checkbox({ checked, onChange, children, label }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; label?: string }) {
  const { c } = useTheme()
  return (
    <Pressable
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
      <View style={{ width: 22, height: 22, borderRadius: radius.sm, borderWidth: 1.5, borderColor: checked ? c.ink : c.lineStrong, backgroundColor: checked ? c.ink : c.surface, alignItems: 'center', justifyContent: 'center', marginTop: 1 }}>
        {checked ? <Ionicons name="checkmark" size={16} color={c.bg} /> : null}
      </View>
      <View style={{ flex: 1 }}>{children}</View>
    </Pressable>
  )
}

/** A small segmented choice (radio group). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const { c } = useTheme()
  return (
    <View role="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', gap: 4, padding: 3, borderRadius: radius.md, backgroundColor: c.sunken, alignSelf: 'flex-start', flexWrap: 'wrap' }}>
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
            style={{ paddingHorizontal: space.md, minHeight: 34, justifyContent: 'center', borderRadius: radius.sm, backgroundColor: on ? c.bg : 'transparent', borderWidth: on ? 1 : 0, borderColor: c.line }}
          >
            <Text variant="caption" tone={on ? 'ink' : 'muted'} style={{ fontWeight: '600' }}>
              {o.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

export function Divider() {
  const { c } = useTheme()
  return <View style={{ height: 1, backgroundColor: c.line }} />
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  const { c } = useTheme()
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md, backgroundColor: c.bg }} accessibilityLabel={label} role="progressbar">
      <ActivityIndicator color={c.brand} />
    </View>
  )
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : 'Something went wrong.'
  return (
    <Card style={{ alignItems: 'flex-start', gap: space.md }}>
      <Text variant="bodyStrong">Couldn't load this</Text>
      <Text tone="muted">{message}</Text>
      {onRetry ? <Button label="Try again" variant="secondary" size="sm" icon="refresh" onPress={onRetry} /> : null}
    </Card>
  )
}

/** Plain words, also when written as "text {value} text" (which React hands over as a list of pieces). */
const isText = (node: ReactNode): boolean => typeof node === 'string' || typeof node === 'number' || (Array.isArray(node) && node.every((x) => x == null || typeof x === 'boolean' || isText(x)))

/** An inline notice: info (sepia) or warning. Text given directly is set in the app's type, never left bare. */
export function Notice({ children, icon = 'information-circle-outline', tone = 'brand', action }: { children: ReactNode; icon?: IconName; tone?: 'brand' | 'warn' | 'danger'; action?: ReactNode }) {
  const { c } = useTheme()
  const fg = { brand: c.brand, warn: c.warn, danger: c.danger }[tone]
  // Outlined, not filled: its button is filled in the same quiet tone and would disappear on it.
  const bg = { brand: c.brandSoft, warn: c.surface, danger: c.dangerSoft }[tone]
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start', padding: space.md, paddingHorizontal: space.lg, borderRadius: radius.md, borderWidth: 1, borderColor: tone === 'warn' ? c.lineStrong : bg, backgroundColor: bg }} role={tone === 'danger' ? 'alert' : undefined}>
      <Ionicons name={icon} size={20} color={fg} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: space.sm }}>
        {isText(children) ? <Text variant="callout">{children}</Text> : children}
        {action}
      </View>
    </View>
  )
}
