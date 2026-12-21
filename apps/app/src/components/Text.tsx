import { Platform, StyleSheet, Text as RNText, type TextProps, type TextStyle } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { DISPLAY_VARIANTS, familyFor, type, type TypeVariant } from '../theme/tokens'

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' })

export type Tone = 'ink' | 'muted' | 'faint' | 'accent' | 'brand' | 'danger' | 'warn' | 'inverse'

export interface AppTextProps extends TextProps {
  variant?: TypeVariant
  tone?: Tone
  color?: string
  center?: boolean
  /** Force the display face (Fraunces) or the text face (Inter), whatever the variant. */
  display?: boolean
}

/**
 * Text from the type scale. Scales with the OS text size (capped where layouts are tight). Weights map to the bundled
 * font files (one family per weight), so a `fontWeight` in `style` picks the right Inter file instead of a faux bold.
 */
export function Text({ variant = 'body', tone = 'ink', color, center, display, style, maxFontSizeMultiplier, ...rest }: AppTextProps) {
  const { c } = useTheme()
  const toneColor = { ink: c.ink, muted: c.muted, faint: c.faint, accent: c.accent, brand: c.brand, danger: c.danger, warn: c.warn, inverse: c.accentInk }[tone]
  const isHeading = variant === 'display' || variant === 'title' || variant === 'headline'
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle
  const weight = flat.fontWeight ?? type[variant].fontWeight
  const useDisplay = display ?? DISPLAY_VARIANTS.has(variant)
  const fontFamily = variant === 'mono' ? MONO : familyFor(weight, useDisplay)
  return (
    <RNText
      role={isHeading ? 'heading' : undefined}
      maxFontSizeMultiplier={maxFontSizeMultiplier ?? (variant === 'display' || variant === 'number' ? 1.6 : 2.2)}
      style={[type[variant], { color: color ?? toneColor }, center && { textAlign: 'center' }, style, { fontFamily, fontWeight: variant === 'mono' ? flat.fontWeight : 'normal' }]}
      {...rest}
    />
  )
}
