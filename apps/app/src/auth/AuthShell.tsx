import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native'
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { brand } from '@sepia/brand'
import { LogoLockup } from '../components/Logo'
import { Text } from '../components/Text'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { night, space } from '../theme/tokens'

/** A gentle fade for the content, nothing more; none at all with reduced motion. */
function Fade({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion()
  return <Animated.View entering={reduced ? undefined : FadeIn.duration(320)}>{children}</Animated.View>
}

/**
 * The frame for /register, /sign-in and /invite, after the site's hero. Wide screens: a paper column with the logo and
 * the form, beside an ink panel with one line of copy. Phones: a single paper column, logo, heading, form.
 */
export function AuthShell({ eyebrow, title, lead, children, aside }: { eyebrow?: string; title: string; lead?: string; children: ReactNode; aside?: ReactNode }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const heading = (
    <View style={{ gap: space.md }}>
      {eyebrow ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.brand }} />
          <Text variant="micro" tone="muted">
            {eyebrow}
          </Text>
        </View>
      ) : null}
      <Text variant="display">{title}</Text>
      {lead ? (
        <Text tone="muted" style={{ fontSize: 17, lineHeight: 25 }}>
          {lead}
        </Text>
      ) : null}
    </View>
  )
  const form = <View style={{ gap: space.lg }}>{children}</View>

  if (wide) {
    return (
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.bg }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, padding: space.xxxl, justifyContent: 'space-between', gap: space.xxl }} keyboardShouldPersistTaps="handled">
          <LogoLockup height={28} />
          <Fade>
            <View style={{ width: '100%', maxWidth: 420, alignSelf: 'center', gap: space.xxl }}>
              {heading}
              {form}
            </View>
          </Fade>
          <Text variant="micro" tone="faint">
            {brand.domain}
          </Text>
        </ScrollView>
        <PaletteOverride palette={night}>
          <InkPanel aside={aside} />
        </PaletteOverride>
      </View>
    )
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xxl, paddingHorizontal: space.xl }} keyboardShouldPersistTaps="handled">
        <View style={{ width: '100%', maxWidth: 480, alignSelf: 'center', gap: space.xxl }}>
          <LogoLockup height={26} />
          <Fade>
            <View style={{ gap: space.xxl }}>
              {heading}
              {form}
              {aside}
            </View>
          </Fade>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

/** The ink half: the promise in one line, three plain facts, and the site's small print. */
function InkPanel({ aside }: { aside?: ReactNode }) {
  const { c } = useTheme()
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, padding: space.xxxl, justifyContent: 'space-between', borderLeftWidth: 1, borderLeftColor: c.line }}>
      <Text variant="micro" tone="faint">
        What your agent does
      </Text>
      <View style={{ gap: space.xxl, maxWidth: 480 }}>
        <Text variant="display" style={{ fontSize: 44, lineHeight: 47, letterSpacing: -1.3 }}>
          {brand.tagline}
        </Text>
        {aside ?? (
          <View style={{ gap: space.md, borderTopWidth: 1, borderTopColor: c.line, paddingTop: space.xl }}>
            <Fact text="A free search of people-search sites, with a screenshot of up to 3 listings per site." />
            <Fact text="A deletion letter to every broker on Sepia’s list that takes email, from a private mailbox that replies come back to." />
            <Fact text="Never sends your ID. You approve before anything goes out." />
          </View>
        )}
      </View>
      <Text variant="micro" tone="faint">
        No password · A sign-in link by email
      </Text>
    </View>
  )
}

function Fact({ text }: { text: string }) {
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
