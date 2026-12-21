import { Platform, Text as RNText, type TextProps } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { type, type TypeVariant } from '../theme/tokens'

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' })

export type Tone = 'ink' | 'muted' | 'faint' | 'accent' | 'danger' | 'warn' | 'inverse'

export interface AppTextProps extends TextProps {
  variant?: TypeVariant
  tone?: Tone
  color?: string
  center?: boolean
}

/** Text from the type scale. Scales with the OS text size (capped where layouts are tight). */
export function Text({ variant = 'body', tone = 'ink', color, center, style, maxFontSizeMultiplier, ...rest }: AppTextProps) {
  const { c } = useTheme()
  const toneColor = { ink: c.ink, muted: c.muted, faint: c.faint, accent: c.accent, danger: c.danger, warn: c.warn, inverse: c.accentInk }[tone]
  const isHeading = variant === 'display' || variant === 'title' || variant === 'headline'
  return (
    <RNText
      role={isHeading ? 'heading' : undefined}
      maxFontSizeMultiplier={maxFontSizeMultiplier ?? (variant === 'display' || variant === 'number' ? 1.6 : 2.2)}
      style={[type[variant], variant === 'mono' && { fontFamily: MONO }, { color: color ?? toneColor }, center && { textAlign: 'center' }, style]}
      {...rest}
    />
  )
}
