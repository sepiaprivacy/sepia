import type { ReactNode } from 'react'
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import Animated, { FadeInDown } from 'react-native-reanimated'
import { Panel } from '../components/Screen'
import { Text } from '../components/Text'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { spoken } from '../lib/speak'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { margin } from '../theme/tokens'
import { useLaid } from './laid'

/**
 * One thing that is said, and what stands behind it. Pressed, it lays its proof on the ink: beside it on a wide screen, and right under
 * it on a phone. One without a proof goes to a page (`onPress`), or only says what it says. The mark at its right edge (`Opens`) stands
 * on every row that opens something, and on no other.
 */
export function Statement({ id, title, detail, when, tone = 'item', unread, struck, onPress, role, says, children }: {
  id: string
  title: string
  detail?: ReactNode
  /** The day in a column of its own, before the title. */
  when?: string
  /** `new`: larger and heavier. `seen`: quiet. */
  tone?: 'item' | 'new' | 'seen'
  unread?: boolean
  /** Gone. The words say so too. */
  struck?: boolean
  /** Where it goes when it has no proof of its own. */
  onPress?: () => void
  /** `button`: it does something here, such as opening a file. */
  role?: 'link' | 'button'
  /** For a screen reader, in place of the words. */
  says?: string
  /** Under the words, and pressed by itself. */
  children?: ReactNode
}) {
  const { c } = useTheme()
  const { wide, large } = useLayout()
  const laid = useLaid()
  const on = laid.open === id
  const proof = onPress ? null : laid.proof(id)
  const press = onPress ?? (proof ? () => laid.lay(on && laid.toInk === null ? null : id) : undefined)
  const beside = !!when && !large
  const words = (hot: boolean) => (
    <View style={{ flexDirection: 'row', columnGap: 16, paddingVertical: wide ? 13 : 12 }}>
      <View style={{ flex: 1, flexDirection: beside ? 'row' : 'column' }}>
        {when ? (
          <Text variant="small" tone="muted" style={beside ? { width: wide ? 96 : 76, lineHeight: 23 } : undefined}>
            {when}
          </Text>
        ) : null}
        <View style={{ flex: beside ? 1 : undefined, gap: 3 }}>
          <Text variant={tone === 'new' ? 'heading' : 'item'} role={undefined} tone={tone === 'seen' || struck ? 'muted' : 'ink'} style={struck && !(on && proof) ? { textDecorationLine: 'line-through', ...(NATIVE ? null : ({ textDecorationColor: c.brand } as object)) } : { textDecorationLine: hot || (on && proof) ? 'underline' : 'none', ...(NATIVE ? null : ({ textUnderlineOffset: 4, textDecorationThickness: 1 } as object)) }}>
            {title}
          </Text>
          {typeof detail === 'string' && detail ? (
            <Text variant="small" tone="muted">
              {detail}
            </Text>
          ) : (
            detail
          )}
        </View>
      </View>
      {press ? <Opens down={!!proof && on && laid.toInk === null} /> : null}
    </View>
  )
  const spokenWords = says ?? [unread ? 'New.' : '', when ? `${when}.` : '', title.replace(/([^.?!])$/, '$1.'), typeof detail === 'string' ? detail : ''].filter(Boolean).join(' ')
  return (
    <View>
      {press ? (
        <Pressable role={role ?? (onPress ? 'link' : 'button')} aria-expanded={onPress ? undefined : on} accessibilityLabel={NATIVE ? spoken(spokenWords) : spokenWords} onPress={press}>
          {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => words(pressed || !!hovered)}
        </Pressable>
      ) : (
        words(false)
      )}
      {on && proof && laid.toInk !== null ? <ToProof /> : null}
      {children}
      {proof ? <UnderRow id={id} /> : null}
    </View>
  )
}

/** On a phone, the proof that is open, right under what was pressed. Nothing on a wide screen. */
export function UnderRow({ id }: { id: string }) {
  const laid = useLaid()
  const motion = useMotion()
  const proof = laid.open === id && laid.toInk === null ? laid.proof(id) : null
  return proof ? (
    <Animated.View entering={motion(FadeInDown.duration(250))} style={{ marginHorizontal: -margin.phone, marginTop: 6, marginBottom: 14 }}>
      <Panel style={{ paddingHorizontal: margin.phone, paddingTop: 20, paddingBottom: 26 }}>{proof}</Panel>
    </Animated.View>
  ) : null
}

/** At the right edge of a row that opens something. It points down while what it opened lies under it. */
export const Opens = ({ down, center }: { down?: boolean; /** Beside two lines that belong together. */ center?: boolean }) => (
  <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no" tone="muted" maxFontSizeMultiplier={1.6} style={{ fontSize: 20, lineHeight: 23, width: 10, textAlign: 'center', ...(center ? null : { alignSelf: 'flex-start' as const }), ...(down ? { transform: [{ rotate: '90deg' }] } : null) }}>
    ›
  </Text>
)

/** Browsers, for the keyboard: from the row to what it laid on the ink. It shows when it has the focus. */
export function ToProof() {
  const { c } = useTheme()
  const [on, setOn] = useState(false)
  if (NATIVE) return null
  return (
    <Pressable role="link" accessibilityLabel="Go to the proof" onPress={() => globalThis.document?.getElementById('proof')?.focus()} onFocus={() => setOn(true)} onBlur={() => setOn(false)} style={on ? { paddingBottom: 12, alignSelf: 'flex-start' } : { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }}>
      <Text variant="small" color={c.ink} style={{ textDecorationLine: 'underline' }}>
        Go to the proof
      </Text>
    </Pressable>
  )
}

/** Statements that belong together. The first and the last bring their own room. */
export const Statements = ({ children }: { children: ReactNode }) => <View style={{ marginVertical: -8 }}>{children}</View>
