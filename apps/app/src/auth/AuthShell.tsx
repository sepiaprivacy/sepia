import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { brand } from '@sepia/brand'
import { Text } from '../components/Text'
import { Sepia, type SepiaPose } from '../guide/Sepia'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'

/** The wordmark: "Sepia" in Fraunces with a small ink rule. */
export function Wordmark({ size = 22 }: { size?: number }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }} accessibilityLabel={brand.name} role="img">
      <Text display variant="title" style={{ fontSize: size, lineHeight: size * 1.2, letterSpacing: -0.3 }} aria-hidden>
        Sepia
      </Text>
      <Text variant="micro" tone="brand" style={{ textTransform: 'uppercase' }} aria-hidden>
        Privacy
      </Text>
    </View>
  )
}

/**
 * The frame for /register, /sign-in and /invite: on wide screens a quiet paper panel with Sepia and the promise on the
 * left and the form on the right; on phones the same, stacked, with the form first in reading order after the title.
 */
export function AuthShell({ pose = 'waving', eyebrow, title, lead, children, aside }: { pose?: SepiaPose; eyebrow?: string; title: string; lead?: string; children: ReactNode; aside?: ReactNode }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const heading = (
    <View style={{ gap: space.md }}>
      {eyebrow ? (
        <Text variant="micro" tone="brand" style={{ textTransform: 'uppercase' }}>
          {eyebrow}
        </Text>
      ) : null}
      <Text variant="display">{title}</Text>
      {lead ? (
        <Text tone="muted" style={{ fontSize: 17, lineHeight: 26 }}>
          {lead}
        </Text>
      ) : null}
    </View>
  )
  const form = <View style={{ backgroundColor: c.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: c.line, padding: wide ? space.xxl : space.xl, gap: space.lg }}>{children}</View>

  if (wide) {
    return (
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.bg }}>
        <View style={{ flex: 1, backgroundColor: c.sunken, padding: space.xxxl, justifyContent: 'space-between', borderRightWidth: 1, borderRightColor: c.line }}>
          <Wordmark />
          <View style={{ gap: space.xl, maxWidth: 460 }}>
            <Sepia pose={pose} size={200} />
            <Text display variant="title" style={{ fontSize: 34, lineHeight: 40 }}>
              {brand.tagline}
            </Text>
            {aside ?? (
              <View style={{ gap: space.sm }}>
                <Pledge text="Legal deletion letters to every registered data broker." />
                <Pledge text="A private mailbox, so brokers never see your inbox." />
                <Pledge text="Never sends your ID. You approve before anything goes out." />
              </View>
            )}
          </View>
          <Text variant="caption" tone="faint">
            {brand.domain}
          </Text>
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: space.xxxl }} keyboardShouldPersistTaps="handled">
          <View style={{ width: '100%', maxWidth: 460, alignSelf: 'center', gap: space.xl }}>
            {heading}
            {form}
          </View>
        </ScrollView>
      </View>
    )
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + space.lg, paddingBottom: insets.bottom + space.xxl, paddingHorizontal: space.lg }} keyboardShouldPersistTaps="handled">
        <View style={{ width: '100%', maxWidth: 520, alignSelf: 'center', gap: space.xl }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Wordmark size={20} />
            <Sepia pose={pose} size={72} />
          </View>
          {heading}
          {form}
          {aside}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

function Pledge({ text }: { text: string }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start' }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.brand, marginTop: 9 }} />
      <Text tone="muted" style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  )
}
