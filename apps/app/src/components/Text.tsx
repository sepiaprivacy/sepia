import type { ComponentRef, ReactNode, Ref } from 'react'
import { StyleSheet, Text as RNText, useWindowDimensions, type TextProps, type TextStyle } from 'react-native'
import { NATIVE } from '../lib/platform'
import { useTheme } from '../theme/ThemeProvider'
import { breakpoints, faceOf, familyFor, KEEPS_WORDS, maxTextScale, MONO_VARIANTS, NARROW_TYPE, type, uncutLine, WIDE_TYPE, wordScale, type TypeVariant } from '../theme/tokens'

export type Tone = 'ink' | 'muted' | 'faint' | 'accent' | 'brand' | 'danger' | 'warn' | 'inverse'

export interface AppTextProps extends TextProps {
  ref?: Ref<ComponentRef<typeof RNText>>
  /** Web: `-1` lets a text take the focus from code, and not by Tab. */
  tabIndex?: 0 | -1
  variant?: TypeVariant
  tone?: Tone
  color?: string
  center?: boolean
  /** Force Geist Mono (labels, data) or Geist, whatever the variant. */
  mono?: boolean
}

/**
 * Text from the type scale. Scales with the OS text size (capped where layouts are tight). Weights map to the bundled
 * font files (one family per weight), so a `fontWeight` in `style` picks the right Geist file instead of a faux bold.
 */
export function Text({ variant = 'body', tone = 'ink', color, center, mono, style, maxFontSizeMultiplier, ...rest }: AppTextProps) {
  const { c } = useTheme()
  const { width } = useWindowDimensions()
  const toneColor = { ink: c.ink, muted: c.muted, faint: c.faint, accent: c.accent, brand: c.brand, danger: c.danger, warn: c.warn, inverse: c.accentInk }[tone]
  const isHeading = variant === 'answer' || variant === 'title' || variant === 'heading'
  const base = { ...type[variant], ...(width >= breakpoints.wide ? WIDE_TYPE[variant] : width <= 360 ? NARROW_TYPE[variant] : null) }
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle
  const size = flat.fontSize ?? base.fontSize
  const isMono = mono ?? MONO_VARIANTS.has(variant)
  const fontFamily = faceOf(familyFor(flat.fontWeight ?? base.fontWeight, isMono), !NATIVE)
  const uncut = !NATIVE ? null : { lineHeight: uncutLine(size, flat.lineHeight ?? base.lineHeight) }
  const cap = maxFontSizeMultiplier ?? (variant === 'answer' || variant === 'number' ? 1.6 : NATIVE && variant === 'title' ? 1.8 : maxTextScale)
  const words = NATIVE && KEEPS_WORDS.has(variant) ? plain(rest.children) : null
  return (
    <RNText
      role={isHeading ? 'heading' : undefined}
      maxFontSizeMultiplier={words && cap ? wordScale(words, size, cap, width, isMono) : cap}
      style={[base, { color: color ?? toneColor }, center && { textAlign: 'center' }, style, { fontFamily, fontWeight: 'normal' }, uncut]}
      {...rest}
    />
  )
}

/** The words of a text that is nothing but words. */
function plain(children: ReactNode): string | null {
  const parts = Array.isArray(children) ? (children as ReactNode[]).filter((x) => x != null && typeof x !== 'boolean') : [children]
  return parts.every((x) => typeof x === 'string' || typeof x === 'number') ? parts.join('') : null
}

/** A letter is a plain email: its lines run full, as they would in a mail client, never evened out by the browser. */
export const fullLines = (!NATIVE ? { textWrap: 'wrap' } : {}) as TextStyle

/** Headings break into even lines on the web, as on the site. Phones have no equivalent and ignore it. */
export const balanced = (!NATIVE ? { textWrap: 'balance' } : {}) as TextStyle
