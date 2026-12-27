import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { Button, type ButtonProps } from '../components/ui'
import { PairedContext, usePaired } from '../ink/Frame'
import { Fade } from '../components/Fade'
import { fullLines, Text } from '../components/Text'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

/** One step of setup is one page of the frame that sign-up has too. */
export { Frame as Step, Headline, Lead, Opening } from '../ink/Frame'

export function Cta(props: ButtonProps) {
  return <Button size="lg" style={usePaired()} {...props} />
}

export function SecondaryCta({ label, onPress }: { label: string; onPress: () => void }) {
  return <Button size="lg" variant="secondary" label={label} onPress={onPress} style={usePaired()} />
}

/** Two buttons side by side. Where the page is narrow they share its width, so that they stay on one line or fill two. */
export function Pair({ children }: { children: ReactNode }) {
  return <PairedContext.Provider value>{children}</PairedContext.Provider>
}

/** What stands above a button and must be read with it: small, centred, a line of its own. */
export function Beside({ children, danger }: { children: ReactNode; danger?: boolean }) {
  return (
    <Text variant={danger ? 'callout' : 'caption'} tone={danger ? 'danger' : 'muted'} center role={danger ? 'alert' : undefined} style={{ width: '100%' }}>
      {children}
    </Text>
  )
}

/** A quiet sentence under the lead, centred like it. */
export function Aside({ children }: { children: ReactNode }) {
  return (
    <Text variant="callout" tone="muted" center>
      {children}
    </Text>
  )
}

/** The mark on a choice: a filled square or circle once it is taken. */
export function ChoiceMark({ on, multi }: { on: boolean; multi?: boolean }) {
  const { c } = useTheme()
  return (
    <View style={{ width: 20, height: 20, borderRadius: multi ? 4 : 10, borderWidth: 1.5, borderColor: on ? c.ink : c.lineStrong, backgroundColor: on && multi ? c.ink : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
      {on ? multi ? <Ionicons name="checkmark" size={14} color={c.bg} /> : <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.ink }} /> : null}
    </View>
  )
}

/** A selectable answer (single or multi select): one row of a list ruled by hairlines, not a box of its own. */
export function Option({ label, detail, icon, selected, onPress, multi, last }: { label: string; detail?: string; icon?: keyof typeof Ionicons.glyphMap; selected: boolean; onPress: () => void; multi?: boolean; last?: boolean }) {
  const { c } = useTheme()
  const { large } = useLayout()
  return (
    <Pressable
      role={multi ? 'checkbox' : 'radio'}
      accessibilityState={multi ? { checked: selected } : { selected }}
      aria-checked={selected}
      accessibilityLabel={detail ? `${label}. ${detail}` : label}
      onPress={() => {
        haptics.select()
        onPress()
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        minHeight: 52,
        paddingVertical: space.sm,
        borderTopWidth: 1,
        borderBottomWidth: last ? 1 : 0,
        borderColor: c.line,
        backgroundColor: pressed || hovered ? c.sunken : 'transparent',
      })}
    >
      {icon ? <Ionicons name={icon} size={20} color={selected ? c.ink : c.muted} /> : null}
      <View style={large ? { flex: 1 } : { display: 'contents' }}>
        <Text style={{ flex: large ? undefined : 1, fontWeight: '500' }}>{label}</Text>
        {detail ? (
          <Text variant="micro" tone="faint" style={{ flexShrink: 1, textAlign: large ? 'left' : 'right' }}>
            {detail}
          </Text>
        ) : null}
      </View>
      {/* A long list of places reads better without sixty empty circles: a single choice is marked once it is made. */}
      {multi || selected ? <ChoiceMark on={selected} multi={multi} /> : null}
    </Pressable>
  )
}

/** Facts as a ruled table: what it is on the left in Geist Mono, what it says on the right. */
export function Facts({ children }: { children: ReactNode }) {
  const { c } = useTheme()
  return <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>{children}</View>
}

export function Fact({ k, children }: { k: string; children: ReactNode }) {
  const { c } = useTheme()
  const { width, large } = useLayout()
  return (
    <View style={{ flexDirection: large ? 'column' : 'row', gap: large ? space.xs : space.md, paddingVertical: space.md + 2, borderTopWidth: 1, borderTopColor: c.line }}>
      <Text variant="micro" tone="faint" style={large ? undefined : { width: width < 480 ? 92 : 120, lineHeight: 22 }}>
        {k}
      </Text>
      <View style={{ flex: large ? undefined : 1, gap: space.xs }}>{typeof children === 'string' ? (
          <Text variant="callout" style={fullLines}>
            {children}
          </Text>
        ) : (
          children
        )}</View>
    </View>
  )
}

/** Fades lines in one after another: opacity only, no movement. */
export function Reveal({ delay, children }: { delay: number; children: ReactNode }) {
  return (
    <Fade delay={delay} duration={400}>
      {children}
    </Fade>
  )
}
