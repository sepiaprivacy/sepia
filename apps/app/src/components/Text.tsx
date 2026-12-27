import type { ReactNode } from 'react'
import { Dimensions, StyleSheet, Text as RNText, type TextProps, type TextStyle } from 'react-native'
import { NATIVE } from '../lib/platform'
import { spoken } from '../lib/speak'
import { useTheme } from '../theme/ThemeProvider'
import { faceOf, familyFor, KEEPS_WORDS, maxTextScale, MONO_VARIANTS, type, uncutLine, wordScale, type TypeVariant } from '../theme/tokens'

export type Tone = 'ink' | 'muted' | 'faint' | 'accent' | 'brand' | 'danger' | 'warn' | 'inverse'

export interface AppTextProps extends TextProps {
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
  const toneColor = { ink: c.ink, muted: c.muted, faint: c.faint, accent: c.accent, brand: c.brand, danger: c.danger, warn: c.warn, inverse: c.accentInk }[tone]
  const isHeading = variant === 'display' || variant === 'title' || variant === 'headline'
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle
  const weight = flat.fontWeight ?? type[variant].fontWeight
  const fontFamily = faceOf(familyFor(weight, mono ?? MONO_VARIANTS.has(variant)), !NATIVE)
  const uncut = !NATIVE ? null : { lineHeight: uncutLine(flat.fontSize ?? type[variant].fontSize, flat.lineHeight ?? type[variant].lineHeight) }
  // Drawn in capitals, spoken as words (lib/speak.ts).
  const label = NATIVE && variant === 'micro' && !rest.accessibilityLabel ? plain(rest.children) : null
  const cap = maxFontSizeMultiplier ?? (variant === 'figure' ? 1.2 : variant === 'display' || variant === 'number' ? 1.6 : NATIVE && variant === 'title' ? 1.8 : maxTextScale)
  const words = NATIVE && KEEPS_WORDS.has(variant) ? plain(rest.children) : null
  return (
    <RNText
      accessibilityLabel={label ? spoken(label) : undefined}
      role={isHeading ? 'heading' : undefined}
      maxFontSizeMultiplier={words && cap ? wordScale(words, flat.fontSize ?? type[variant].fontSize, cap, Dimensions.get('window').width, mono ?? MONO_VARIANTS.has(variant)) : cap}
      style={[type[variant], { color: color ?? toneColor }, center && { textAlign: 'center' }, style, { fontFamily, fontWeight: 'normal' }, uncut]}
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
