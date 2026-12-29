import { useImperativeHandle, useMemo, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { Pressable, RefreshControl, View, type ScrollView } from 'react-native'
import { useNavigation, useScrollToTop } from 'expo-router'
import Animated, { FadeInDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { InsideContext, LaidContext, type Laid } from '../frame/laid'
import { useMotion } from '../lib/motion'
import { NATIVE } from '../lib/platform'
import { PaletteOverride, useLayout, useTheme } from '../theme/ThemeProvider'
import { margin, panelOf, space } from '../theme/tokens'
import { useContext } from 'react'
import { KeyboardSafe, PageScroll } from './KeyboardSafe'
import { BackLink, HomeMark, Places, WhatsNew } from './Nav'
import { balanced, Text } from './Text'

/** Text runs no wider than this, and neither does what stands under it. */
export const COLUMN = 592
/** The share of a wide screen that is paper. */
const PAPER = 0.55
/** A sheet on the ink is no wider. */
const SHEET = 560

/**
 * Has the page moved so far that its title is gone? Under a bar, the bar then shows the title and a line below it, which
 * is what a phone's own bar does (Nav.tsx, BackBar). Never in a browser.
 */
export function usePastTitle(deep: boolean) {
  const navigation = useNavigation()
  const [past, setPast] = useState(false)
  const onPast = (now: boolean) => {
    setPast(now)
    if (deep) navigation.setOptions({ headerShadowVisible: now } as object)
  }
  return { past, onPast: NATIVE ? onPast : undefined }
}

/** Where a page ends under the clock, once something has gone there. */
function TopLine({ show }: { show: boolean }) {
  const { c } = useTheme()
  return NATIVE ? <View style={{ height: 1, marginBottom: -1, zIndex: 1, backgroundColor: show ? c.line : 'transparent' }} /> : null
}

/** The ink: whatever is inside is drawn for it. */
export function Panel({ children, style, end }: { children: ReactNode; style?: object; /** The last thing on a phone's page: pulled further, there is more ink and no strip of paper. */ end?: boolean }) {
  const { c } = useTheme()
  const panel = panelOf(c)
  return (
    <PaletteOverride palette={panel}>
      <View style={[{ backgroundColor: panel.bg }, style]}>
        {end && NATIVE ? <View style={{ position: 'absolute', bottom: -1000, left: 0, right: 0, height: 1000, backgroundColor: panel.bg }} /> : null}
        {children}
      </View>
    </PaletteOverride>
  )
}

export interface ScreenProps {
  children?: ReactNode
  /** The page's sentence. */
  title?: string
  /** Home's own sentence is larger, and is read out when it changes. */
  answer?: boolean
  /** Quieter, right under the sentence. */
  lead?: ReactNode
  /** Above the sentence: whose page this is. */
  top?: ReactNode
  /** Opened from another page: a way back over it, and no places on a phone. */
  deep?: boolean
  /** On the ink when no proof is open. On a phone it ends the page. */
  ink?: ReactNode
  /** The proof of a row (frame/Statement.tsx). */
  proof?: (id: string) => ReactNode
  /** The row whose proof lies there first, on a wide screen. */
  first?: string | null
  /** Open on a phone too, where nothing opens by itself: a report whose newest step is what they came for. */
  opened?: boolean
  /** What the ink is, for a screen reader. */
  inkLabel?: string
  /** After everything else on the paper. */
  foot?: ReactNode
  onRefresh?: () => Promise<unknown>
  /** What lies on the ink changes with it: the ink is then read from its top again. */
  inkKey?: string
  /** For a page that scrolls itself to one of its parts. */
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>
}

/**
 * A page of the app, on two materials: paper is what we tell you, ink is where the proof lies. Wide, they stand side by side and each
 * scrolls by itself. On a phone it is one page: a proof opens under its row, and `ink` ends the page. Without either it is paper alone,
 * and its one column stands in the middle of a wide screen.
 */
export function Screen({ children, title, answer, lead, top, deep = false, ink, proof, first = null, opened, inkLabel = 'The proof', foot, onRefresh, inkKey, scrollRef }: ScreenProps) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { wide, width, height } = useLayout()
  const inside = useContext(InsideContext)
  const motion = useMotion()
  const [refreshing, setRefreshing] = useState(false)
  const own = useRef<ComponentRef<typeof ScrollView>>(null)
  useImperativeHandle(scrollRef, () => own.current!, [])
  // The tab somebody is on, pressed again, goes back to the top, as everywhere on a phone.
  useScrollToTop(own)
  const { past, onPast } = usePastTitle(deep)

  // Nothing pressed yet: a wide screen shows the first proof, a phone only where it is asked for.
  const [pressed, setPressed] = useState<string | null | undefined>(undefined)
  const open = pressed === undefined ? (wide || opened ? first : null) : pressed
  const two = wide && !!(ink || proof)
  const side = wide ? Math.min(margin.wide, Math.max(margin.least, width * 0.044)) : margin.phone
  const paperWide = two ? Math.round(width * PAPER) : width
  const column = Math.min(paperWide - 2 * side, COLUMN)
  // The first line on the ink stands level with the sentence, whatever stands over that: a way back, the names of several people.
  const [titleAt, setTitleAt] = useState(deep && inside ? 44 : 0)
  const above = Math.min(104, Math.max(36, height * (answer ? 0.1 : 0.07)))
  const laid = useMemo<Laid>(() => ({ open, lay: setPressed, proof: proof ?? (() => null), toInk: two ? paperWide - side - column : null }), [open, proof, two, paperWide, side, column])
  const shown = two && open && proof ? proof(open) : null

  const refresh = onRefresh ? (
    <RefreshControl
      refreshing={refreshing}
      tintColor={c.brand}
      colors={[c.brand]}
      onRefresh={async () => {
        setRefreshing(true)
        try {
          await onRefresh()
        } finally {
          setRefreshing(false)
        }
      }}
    />
  ) : undefined

  const said = title ? (
    <View accessibilityLiveRegion={answer ? 'polite' : undefined} aria-live={answer ? 'polite' : undefined} onLayout={two ? (e) => setTitleAt(e.nativeEvent.layout.y) : undefined}>
      <Text variant={answer ? 'answer' : 'title'} aria-level={1} nativeID="page" style={balanced}>
        {/* A number stays on the line of its word. */}
        {title.replace(/(\d+) /g, '$1 ')}
      </Text>
    </View>
  ) : null

  const paper = (
    <View style={{ width: '100%', maxWidth: wide ? column : undefined, flexGrow: 1, alignSelf: wide && !two ? 'center' : undefined }}>
      {top}
      {deep && wide && inside ? <BackLink /> : null}
      {said}
      {typeof lead === 'string' ? (
        <Text tone="muted" style={{ marginTop: 14 }}>
          {lead}
        </Text>
      ) : lead ? (
        <View style={{ marginTop: 14 }}>{lead}</View>
      ) : null}
      {children ? <View style={{ marginTop: title || lead ? (wide ? 36 : 26) : 0, gap: wide ? 44 : 34 }}>{children}</View> : null}
      {foot ? <View style={{ marginTop: wide ? 56 : 34 }}>{foot}</View> : null}
    </View>
  )

  const page = (
    // The top inset is outside what scrolls, so nothing passes under the clock.
    <KeyboardSafe style={{ backgroundColor: c.bg, paddingTop: deep && !wide ? 0 : insets.top }}>
      {deep && !wide ? null : <TopLine show={past} />}
      <PageScroll ref={own} onPast={onPast} style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ flexGrow: 1 }} refreshControl={refresh}>
        {wide ? (
          <>
            {inside ? (
              <View style={{ paddingHorizontal: side, paddingTop: 22, flexDirection: 'row', justifyContent: 'space-between' }}>
                <Places />
                {two ? null : <WhatsNew />}
              </View>
            ) : null}
            <View style={{ flexGrow: 1, paddingHorizontal: side, paddingTop: above, paddingBottom: answer ? 44 : 96 }}>{paper}</View>
          </>
        ) : (
          <>
            {deep || !inside ? null : (
              <View style={{ paddingHorizontal: side, paddingTop: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <HomeMark />
                <WhatsNew />
              </View>
            )}
            <View style={{ paddingHorizontal: side, paddingTop: 14, paddingBottom: ink ? 28 : insets.bottom + 48 }}>{paper}</View>
            {ink ? (
              <Panel end style={{ flexGrow: 1, paddingHorizontal: side, paddingTop: 22, paddingBottom: (deep ? insets.bottom : 0) + 34 }}>
                <View role="region" aria-label={inkLabel}>
                  {ink}
                </View>
              </Panel>
            ) : null}
          </>
        )}
      </PageScroll>
    </KeyboardSafe>
  )

  return (
    <LaidContext.Provider value={laid}>
      {two ? (
        <View style={{ flex: 1, flexDirection: 'row' }}>
          {NATIVE ? null : <SkipLink />}
          <View style={{ width: paperWide }}>{page}</View>
          <Panel style={{ flex: 1, minWidth: 0 }}>
            {inside ? (
              <View style={{ paddingHorizontal: side, paddingTop: insets.top + 22, alignItems: 'flex-end' }}>
                <WhatsNew />
              </View>
            ) : null}
            <PageScroll key={inkKey} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: side, paddingTop: above + titleAt + (answer ? 12 : 9), paddingBottom: 48 }}>
              <View role="region" aria-label={inkLabel} nativeID="proof" tabIndex={-1} style={{ width: '100%', maxWidth: SHEET, alignSelf: 'center' }}>
                {/* Another proof is laid down: the sheet rises once. */}
                <Animated.View key={shown ? open : 'ink'} entering={motion(FadeInDown.duration(shown ? 250 : 500).withInitialValues({ opacity: 0, transform: [{ translateY: 24 }] }))}>
                  {shown ?? ink}
                </Animated.View>
              </View>
            </PageScroll>
          </Panel>
        </View>
      ) : (
        <>
          {NATIVE ? null : <SkipLink />}
          {page}
        </>
      )}
    </LaidContext.Provider>
  )
}

/** For the keyboard: past the places, to what the page says. It shows when it has the focus. */
function SkipLink() {
  const { c } = useTheme()
  const [on, setOn] = useState(false)
  const go = () => {
    const at = globalThis.document?.getElementById('page')
    at?.setAttribute('tabindex', '-1')
    at?.focus()
  }
  return (
    <Pressable role="link" accessibilityLabel="Skip to the page" onPress={go} onFocus={() => setOn(true)} onBlur={() => setOn(false)} style={{ position: 'absolute', zIndex: 9, left: space.md, top: on ? space.md : -80, backgroundColor: c.accent, paddingVertical: space.md, paddingHorizontal: space.lg, borderRadius: 4 }}>
      <Text color={c.accentInk}>Skip to the page</Text>
    </Pressable>
  )
}
