import type { ReactNode } from 'react'
import { ScrollView, View } from 'react-native'
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { KeyboardSafe, keyboardScroll, PageScroll } from '../components/KeyboardSafe'
import { LogoLockup } from '../components/Logo'
import { balanced, Text } from '../components/Text'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { night, space } from '../theme/tokens'
import { InkField, type InkShape } from './InkField'

/** A gentle fade for the content, nothing more; none at all with reduced motion. */
function Fade({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion()
  return <Animated.View entering={reduced ? undefined : FadeIn.duration(320)}>{children}</Animated.View>
}

/**
 * The frame for every screen outside the app itself: register, sign in, invites, and the pages a link from an email
 * opens. After the site's hero: words on paper, beside an ink panel on wide screens. Phones get the paper alone.
 *
 * `aside` stands at the foot of the ink panel (under the form on phones). Pass "facts" for what the agent does, which
 * only wide screens have room for.
 */
export function AuthShell({ title, lead, children, aside, shape }: { title: string; lead?: ReactNode; children?: ReactNode; aside?: ReactNode | 'facts'; shape?: InkShape }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const body = (
    <Fade>
      <View style={{ gap: space.xxl }}>
        <View style={{ gap: space.md }}>
          <Text variant="display" style={balanced}>{title}</Text>
          {typeof lead === 'string' ? (
            <Text tone="muted" style={{ fontSize: 17, lineHeight: 25 }}>
              {lead}
            </Text>
          ) : (
            lead
          )}
        </View>
        {children ? <View style={{ gap: space.lg }}>{children}</View> : null}
        {!wide && aside && aside !== 'facts' ? <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: space.lg }}>{aside}</View> : null}
      </View>
    </Fade>
  )

  if (wide) {
    return (
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.bg }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, padding: space.xxxl, gap: space.xxl }} {...keyboardScroll}>
          <LogoLockup height={28} />
          {/* The bottom padding is the logo's height, so the words sit in the middle of the screen. */}
          <View style={{ flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 420, alignSelf: 'center', paddingBottom: 28 + space.xxl }}>{body}</View>
        </ScrollView>
        <PaletteOverride palette={night}>
          <InkPanel aside={aside === 'facts' ? <Facts /> : aside} shape={shape} />
        </PaletteOverride>
      </View>
    )
  }

  return (
    <KeyboardSafe style={{ backgroundColor: c.bg, paddingTop: insets.top }}>
      {/* Another heading is another page: it starts at its top, wherever the one before was scrolled to. */}
      <PageScroll key={title} contentContainerStyle={{ flexGrow: 1, paddingTop: space.xl, paddingBottom: insets.bottom + space.xxl, paddingHorizontal: space.xl }}>
        <View style={{ width: '100%', maxWidth: 480, alignSelf: 'center', gap: space.xxxl }}>
          <LogoLockup height={26} />
          {body}
        </View>
      </PageScroll>
    </KeyboardSafe>
  )
}

function InkPanel({ aside, shape }: { aside?: ReactNode; shape?: InkShape }) {
  const { c } = useTheme()
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, borderLeftWidth: 1, borderLeftColor: c.line }}>
      <View style={{ flex: 1 }}>
        <InkField shape={shape} />
      </View>
      {aside ? <View style={{ paddingHorizontal: space.xxxl, paddingTop: space.xl, paddingBottom: space.xxxl, borderTopWidth: 1, borderTopColor: c.line }}>{aside}</View> : null}
    </View>
  )
}

const FACTS = [
  'A free search of people-search sites, with a screenshot of up to 3 listings per site.',
  'A deletion letter to every broker on Sepia’s list that takes email, from a private mailbox that replies come back to.',
  'Never sends your ID. You approve before anything goes out.',
]

/** What the agent does, in three plain lines. */
function Facts() {
  return (
    <View style={{ gap: space.md, maxWidth: 560 }}>
      {FACTS.map((text) => (
        <Text key={text} variant="callout" tone="muted">
          {text}
        </Text>
      ))}
    </View>
  )
}
