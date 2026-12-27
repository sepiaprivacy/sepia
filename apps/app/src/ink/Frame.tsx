import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, View, type LayoutChangeEvent, type ViewStyle } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import Animated, { Easing, FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Stack } from 'expo-router/stack'
import { KeyboardSafe, PageScroll, useKeyboardOpen } from '../components/KeyboardSafe'
import { LogoLockup } from '../components/Logo'
import { balanced, Text } from '../components/Text'
import { RuledFields } from '../components/ui'
import { NATIVE } from '../lib/platform'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { night, radius, space, wordScale } from '../theme/tokens'
import { InkArt } from './InkArt'
import { drawable, type Scene } from './scene'
import { Seam, SEAM } from './Seam'

// The one frame of sign-up, sign-in, the pages an email leads to, and every step of setup. It is the site's: a bar of
// ink with the line logo, then a hard split of paper and ink, with the words centred on the paper and a picture made of
// type on the ink. On a phone the ink is the top of the page and breaks into it; the buttons stay in reach of a thumb.

/** What stands on the ink beside the picture. Everything in it must be true, and none of it is the only place it is said. */
export interface ReadOut {
  label?: string
  /** Set large, under the label. */
  value?: string
  /** At the right, with a dot: a state in a word or two. Wide screens only. */
  state?: string
  /** Wide screens only: a phone has no room to explain its picture. */
  quiet?: boolean
}

export interface Progress {
  phases: readonly string[]
  phase: string
  /** 0 to 1. */
  done: number
  onBack?: () => void
  /** A line above the page at every step: whose setup this is. */
  notice?: ReactNode
}
/** Set by a flow of several steps (Flow.tsx). Without it the bar is the logo alone. */
export const ProgressContext = createContext<Progress | null>(null)

/** How much of a phone's height the ink takes: much where there is little to do, little where there is a form. */
const INK = { tall: 0.4, mid: 0.29, low: 0.21 } as const
const PAGE_WIDTH = 528

/** True while somebody types on a phone, on a page that makes room for it: what only explains steps aside (Lead). */
const Folded = createContext(false)

export interface FrameProps {
  scene: Scene
  read?: ReadOut
  ink?: keyof typeof INK
  children: ReactNode
  /** The buttons, and what must stand beside them. */
  footer?: ReactNode
  /** On the ink instead of a read-out, where the page stands beside it (a letter). Not shown on a phone: put it in the page there. */
  onInk?: ReactNode
  /** The field is near the top: while somebody types, the ink shrinks and the explanation steps aside so that the question stays in sight. */
  folds?: boolean
  /** Another page starts at its top, wherever the one before was scrolled to. */
  page?: string
  /** False where there is no navigator to tell about the status bar. */
  routed?: boolean
}

export function Frame({ scene, ...rest }: FrameProps) {
  const { c } = useTheme()
  const { wide } = useLayout()
  // The same scene written again by the next render is still the same scene, and nothing is drawn for it.
  const same = useMemo(() => scene, [JSON.stringify(scene)])
  const props = { ...rest, scene: same }
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      {/* The bar is ink in both schemes, and the clock stands on it. */}
      {NATIVE && props.routed !== false ? <Stack.Screen options={{ statusBarStyle: 'light' }} /> : null}
      <RuledFields.Provider value>
        <PaletteOverride palette={night}>
          <Bar />
        </PaletteOverride>
        {wide ? <Split {...props} /> : <Stacked {...props} />}
      </RuledFields.Provider>
    </View>
  )
}

function Bar() {
  const { c } = useTheme()
  const { wide, width } = useLayout()
  const insets = useSafeAreaInsets()
  const at = useContext(ProgressContext)
  const now = at ? at.phases.indexOf(at.phase) : -1
  return (
    <View style={{ backgroundColor: c.bg, paddingTop: insets.top, zIndex: 2 }}>
      {/* The site's own height and margins (components/Nav.astro), with the phases where the site has its links. */}
      <View style={{ height: wide ? 64 : 52, flexDirection: 'row', alignItems: 'center', gap: wide ? space.lg : space.xs, paddingHorizontal: wide ? Math.max(space.xl, (width - 1244) / 2) : at?.onBack ? space.sm : space.xl }}>
        {!wide && at?.onBack ? (
          <Pressable onPress={at.onBack} role="button" accessibilityLabel="Back" style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="arrow-back" size={20} color={c.ink} />
          </Pressable>
        ) : null}
        <LogoLockup height={24} />
        {wide && at ? (
          <View role="list" accessibilityLabel="Setup" style={{ flexDirection: 'row', flexShrink: 1, gap: 2 }}>
            {at.phases.map((p, i) => (
              <View key={p} role="listitem" aria-current={i === now ? 'step' : undefined} style={{ height: 36, paddingHorizontal: width < 1100 ? 7 : 10, justifyContent: 'center', borderRadius: radius.sm, backgroundColor: i === now ? c.sunken : 'transparent' }}>
                <Text variant="micro" color={i === now ? c.ink : i < now ? c.muted : c.faint} numberOfLines={1}>
                  {p}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <View style={{ flex: 1 }} />
        {wide ? (
          at?.onBack ? (
            <Pressable onPress={at.onBack} role="button" accessibilityLabel="Back" style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ height: 44, paddingHorizontal: space.lg, justifyContent: 'center', borderRadius: radius.sm, backgroundColor: pressed || hovered ? c.sunken2 : c.sunken })}>
              <Text variant="micro">← Back</Text>
            </Pressable>
          ) : null
        ) : at ? (
          <Text variant="micro" tone="muted" maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ flexShrink: 1, paddingRight: at.onBack ? space.md : 0 }}>
            {at.phase}
          </Text>
        ) : null}
      </View>
      <View style={{ height: 1, backgroundColor: c.line }} />
      {at ? <Rule at={at} /> : null}
    </View>
  )
}

/** Where the last step left the line, so that it grows from there although each step draws its own bar. */
let reached = 0

function Rule({ at }: { at: Progress }) {
  const { c } = useTheme()
  const reduced = useReducedMotion()
  const w = useSharedValue(reduced ? at.done : reached)
  useEffect(() => {
    reached = at.done
    w.value = reduced ? at.done : withTiming(at.done, { duration: 500, easing: Easing.out(Easing.cubic) })
  }, [at.done, w, reduced])
  const bar = useAnimatedStyle(() => ({ width: `${Math.round(w.value * 1000) / 10}%` }))
  const percent = Math.round(at.done * 100)
  return (
    <View role="progressbar" accessibilityLabel={`${at.phase}, ${percent} percent`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }}>
      <Animated.View style={[{ height: 2, backgroundColor: c.brand }, bar]} />
    </View>
  )
}

/** The words come up in a short fade, with nothing else moving; at once with reduced motion. */
function Page({ children, tight }: { children: ReactNode; tight?: boolean }) {
  const reduced = useReducedMotion()
  return (
    <Animated.View entering={reduced ? undefined : FadeIn.duration(320)} style={{ width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center', paddingHorizontal: space.xl, gap: tight ? space.lg : space.xl + 2 }}>
      {children}
    </Animated.View>
  )
}

/** Is there more of this page than its window shows? Then a hairline over the buttons says that it goes on under them. */
function useLonger() {
  const [size, setSize] = useState({ page: 0, content: 0 })
  return {
    longer: size.page > 0 && size.content > size.page + 1,
    page: size.page,
    onLayout: (e: LayoutChangeEvent) => {
      const page = Math.floor(e.nativeEvent.layout.height)
      setSize((s) => (s.page === page ? s : { ...s, page }))
    },
    onContentSizeChange: (_w: number, h: number) => setSize((s) => (s.content === Math.floor(h) ? s : { ...s, content: Math.floor(h) })),
  }
}

/** A browser keeps the buttons in sight as part of the page, so they are reached after it by keyboard and by reader. */
const STICKY = { position: 'sticky', bottom: 0, zIndex: 1 } as unknown as ViewStyle
/** What gets the focus is scrolled clear of them. */
const CLEAR = (NATIVE ? null : { scrollPaddingBottom: 180, scrollPaddingTop: 24 }) as object

function Split({ scene, read, children, footer, onInk, page }: FrameProps) {
  const { c } = useTheme()
  const at = useContext(ProgressContext)
  const { longer, onLayout, onContentSizeChange } = useLonger()
  const insets = useSafeAreaInsets()
  const foot = footer ? (
    <View style={[{ backgroundColor: c.bg, alignItems: 'center', paddingHorizontal: space.xl, borderTopWidth: 1, borderTopColor: longer ? c.line : 'transparent', paddingTop: longer ? space.lg : space.xl + 2, paddingBottom: (longer ? space.lg : space.xxxl) + insets.bottom }, NATIVE ? null : STICKY]}>
      <View style={{ width: '100%', maxWidth: PAGE_WIDTH - space.xl * 2, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm, rowGap: space.md }}>{footer}</View>
    </View>
  ) : null
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        {at?.notice ? <Notice>{at.notice}</Notice> : null}
        <KeyboardSafe>
          <PageScroll key={page} onLayout={onLayout} onContentSizeChange={onContentSizeChange} style={[{ flex: 1 }, footer ? CLEAR : null]} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingTop: space.xxxl, paddingBottom: footer ? 0 : space.xxxl }}>
            <Page>{children}</Page>
            {NATIVE ? null : foot}
          </PageScroll>
          {NATIVE ? foot : null}
        </KeyboardSafe>
      </View>
      <PaletteOverride palette={night}>
        <InkSide>
          <InkArt scene={scene} wide foot={0} aside={false} />
          <OtherScript scene={scene} foot={0} />
          {onInk ? (
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: space.xxl }} showsVerticalScrollIndicator={false}>
              <View style={{ width: '100%', maxWidth: 610, alignSelf: 'center' }}>
                {/* A sheet of paper lies on the ink, in the scheme of the page beside it. */}
                <PaletteOverride palette={c}>{onInk}</PaletteOverride>
              </View>
            </ScrollView>
          ) : read ? (
            <Reading read={read} wide />
          ) : null}
        </InkSide>
      </PaletteOverride>
    </View>
  )
}

function InkSide({ children }: { children: ReactNode }) {
  const { c } = useTheme()
  return <View style={{ flex: 1, minWidth: 0, backgroundColor: c.bg, borderLeftWidth: 1, borderLeftColor: c.line, overflow: 'hidden' }}>{children}</View>
}

function Stacked(props: FrameProps) {
  const at = useContext(ProgressContext)
  return (
    <>
      {at?.notice ? <Notice>{at.notice}</Notice> : null}
      <KeyboardSafe>
        <PhonePage {...props} />
      </KeyboardSafe>
    </>
  )
}

function PhonePage({ scene, read, ink = 'mid', children, footer, folds, page }: FrameProps) {
  const { c } = useTheme()
  const { width, height, large } = useLayout()
  const insets = useSafeAreaInsets()
  const typing = useKeyboardOpen()
  const { longer, onLayout, onContentSizeChange } = useLonger()
  const folded = !!folds && typing
  // At the largest text sizes two buttons cover half of a small phone: there they stand at the end of the page.
  const inPage = large && height < 800
  // With a keyboard on it a small phone has no room for more than the question and the field.
  const tall = folded ? (height < 740 ? 0 : 112) : Math.max(large || height < 700 ? 104 : 148, Math.min(460, Math.round(height * INK[ink] * (large ? 0.6 : height < 700 ? 0.8 : 1))))
  // Little ink gets a flat seam, or there would be nothing left of the picture, and no read-out.
  const flat = folded || large
  const under = flat ? 18 : SEAM * 0.6
  const reads = !!read && !read.quiet && !flat
  const foot = footer ? (
    <View style={[{ backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: longer && !inPage ? c.line : 'transparent', paddingHorizontal: space.xl, paddingTop: space.md, paddingBottom: typing ? space.md : Math.max(insets.bottom, space.lg) + space.sm }, NATIVE ? null : { ...STICKY, marginTop: 'auto' }]}>
      <View style={{ width: '100%', maxWidth: PAGE_WIDTH - space.xl * 2, alignSelf: 'center', gap: space.sm }}>{footer}</View>
    </View>
  ) : null
  return (
    <>
      <PageScroll key={page} onLayout={onLayout} onContentSizeChange={onContentSizeChange} style={[{ flex: 1 }, footer ? CLEAR : null]} contentContainerStyle={{ flexGrow: 1, paddingBottom: footer && !(NATIVE && !inPage) ? 0 : footer ? space.xl : insets.bottom + space.xxl }} showsVerticalScrollIndicator={false}>
        <PaletteOverride palette={night}>
          <View style={{ height: tall, backgroundColor: night.bg, overflow: 'hidden' }}>
            {tall ? <InkArt scene={scene} wide={false} foot={under} aside={reads && !!read?.value} /> : null}
            {tall ? <OtherScript scene={scene} foot={under} /> : null}
            {read && reads ? <Reading read={read} /> : null}
            <PaletteOverride palette={c}>{tall ? <Seam width={width} flat={flat} /> : null}</PaletteOverride>
          </View>
        </PaletteOverride>
        <View style={{ paddingTop: tall ? space.sm : space.xl, paddingBottom: space.sm }}>
          <Folded.Provider value={folded}>
            <Page tight={folded}>{children}</Page>
          </Folded.Provider>
        </View>
        {!NATIVE || inPage ? foot : null}
      </PageScroll>
      {typing && height >= 800 && !large && scene.kind === 'large' && scene.fine ? <Pinned scene={scene} /> : null}
      {NATIVE && !inPage ? foot : null}
    </>
  )
}

/** Signing, with the keyboard up and the page far down: what is typed still grows in sight, in a strip under the bar. */
function Pinned({ scene }: { scene: Scene }) {
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 96, backgroundColor: night.bg, borderBottomWidth: 1, borderBottomColor: night.line, overflow: 'hidden', pointerEvents: 'none' }}>
      <InkArt scene={scene} wide={false} foot={0} aside={false} />
    </View>
  )
}

/** A name in a script the pictures' type does not have. The line opens its gap, and the name stands in it in the device's own type. */
function OtherScript({ scene, foot }: { scene: Scene; foot: number }) {
  if (scene.kind !== 'line' || drawable(scene.text)) return null
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: foot, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
      <Text numberOfLines={1} maxFontSizeMultiplier={1} style={{ fontSize: 24, lineHeight: 34, fontWeight: '500', maxWidth: '80%' }}>
        {scene.text}
      </Text>
    </View>
  )
}

function Notice({ children }: { children: ReactNode }) {
  const { c } = useTheme()
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>
      <View style={{ width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center', paddingHorizontal: space.xl }}>{children}</View>
    </View>
  )
}

/** The read-out, on its own patch of ink, as on the site's hero. */
function Reading({ read, wide }: { read: ReadOut; wide?: boolean }) {
  const { c } = useTheme()
  const patch: ViewStyle = { position: 'absolute', bottom: wide ? space.xl : SEAM - 26, backgroundColor: c.bg, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: space.sm }
  return (
    <>
      {read.label ? (
        <View style={[patch, { left: wide ? 18 : 14, maxWidth: wide ? '62%' : read.value ? '48%' : '92%' }]}>
          <Text variant="micro" tone="muted" style={wide ? undefined : { fontSize: 11, lineHeight: 15 }}>
            {read.label}
          </Text>
          {read.value ? (
            <Text mono style={{ fontSize: wide ? 26 : 20, lineHeight: wide ? 32 : 26, letterSpacing: -0.6, paddingTop: 2, fontVariant: ['tabular-nums'] }}>
              {read.value}
            </Text>
          ) : null}
        </View>
      ) : null}
      {wide && read.state ? (
        <View style={[patch, { right: 18, flexDirection: 'row', alignItems: 'center', gap: space.sm }]}>
          <View aria-hidden style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.brand }} />
          <Text variant="micro">{read.state}</Text>
        </View>
      ) : null}
    </>
  )
}

/** A browser evens out the lines of a block; a phone has no such thing and takes a line break. */
const OWN_LINE = (NATIVE ? null : { display: 'block' }) as object

/** Where a browser balances lines, Android has a setting for it and an iPhone at least keeps a last word company. */
const EVEN = { textBreakStrategy: 'balanced', lineBreakStrategyIOS: 'push-out' } as const

/**
 * The question of the page, short, large and centred. `quiet` is its second line in faint ink, like the second line of
 * the site's hero: one heading, read as one.
 */
export function Headline({ text, quiet, small }: { text: string; quiet?: string; small?: boolean }) {
  const { wide, width } = useLayout()
  // The site's sizes, a step down where the paper is narrow, so that a short line stays one line.
  // While somebody types on a phone the question makes room for the line that is written.
  const folded = useContext(Folded)
  const size = folded ? 24 : wide ? (width < 1100 ? (small ? 36 : 42) : small ? 42 : 48) : (small ? 30 : 34) - (width < 360 ? 4 : 0)
  const type = { fontSize: size, lineHeight: Math.round(size * 1.05), letterSpacing: size * -0.03, textAlign: 'center' as const }
  // Both lines grow with the system's text size by the same amount: as far as the longest word of either still fits.
  const cap = NATIVE ? Math.min(wordScale(text, size, 1.8, width), wordScale(quiet ?? '', size, 1.8, width)) : undefined
  return (
    <Text variant="title" maxFontSizeMultiplier={cap} style={[type, balanced]} {...EVEN}>
      {text}
      {quiet ? (
        // An inline span inside the heading, not a second heading.
        <Text variant="title" tone="faint" role={undefined} maxFontSizeMultiplier={cap} style={[type, OWN_LINE, balanced]}>
          {NATIVE ? '\n' : null}
          {quiet}
        </Text>
      ) : null}
    </Text>
  )
}

/** What the page is about, under its heading. */
export function Lead({ children }: { children: ReactNode }) {
  const { wide } = useLayout()
  if (useContext(Folded)) return null
  return (
    <Text tone="muted" center {...EVEN} style={[{ fontSize: wide ? 17 : 16, lineHeight: wide ? 26 : 24 }, balanced]}>
      {children}
    </Text>
  )
}

/** The heading and what it is about, closer to each other than to the rest. */
export function Opening({ children }: { children: ReactNode }) {
  return <View style={{ gap: space.lg }}>{children}</View>
}

/** Buttons that belong to a form and follow it: side by side beside the ink, one above the other on a phone. */
export function Buttons({ children }: { children: ReactNode }) {
  const { wide } = useLayout()
  return <View style={wide ? { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm } : { gap: space.sm }}>{children}</View>
}
