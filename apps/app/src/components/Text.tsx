import { Platform, StyleSheet, Text as RNText, type TextProps, type TextStyle } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { familyFor, MONO_VARIANTS, type, uncutLine, type TypeVariant } from '../theme/tokens'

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
  const fontFamily = familyFor(weight, mono ?? MONO_VARIANTS.has(variant))
  const uncut = Platform.OS === 'web' ? null : { lineHeight: uncutLine(flat.fontSize ?? type[variant].fontSize, flat.lineHeight ?? type[variant].lineHeight) }
  return (
    <RNText
      role={isHeading ? 'heading' : undefined}
      maxFontSizeMultiplier={maxFontSizeMultiplier ?? (variant === 'figure' ? 1.2 : variant === 'display' || variant === 'number' ? 1.6 : 2.2)}
      style={[type[variant], { color: color ?? toneColor }, center && { textAlign: 'center' }, style, { fontFamily, fontWeight: 'normal' }, uncut]}
      {...rest}
    />
  )
}

/** A letter is a plain email: its lines run full, as they would in a mail client, never evened out by the browser. */
export const fullLines = (Platform.OS === 'web' ? { textWrap: 'wrap' } : {}) as TextStyle

/** Headings break into even lines on the web, as on the site. Phones have no equivalent and ignore it. */
export const balanced = (Platform.OS === 'web' ? { textWrap: 'balance' } : {}) as TextStyle
