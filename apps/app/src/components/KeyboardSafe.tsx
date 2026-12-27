import { createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { Keyboard, Platform, ScrollView, TextInput, View, type KeyboardEvent, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native'
import { covered, revealBy } from '../lib/keyboard'
import { NATIVE } from '../lib/platform'

const Open = createContext(false)
/** Is the keyboard over this page? Then the room kept free for the home indicator is under it. */
export const useKeyboardOpen = () => useContext(Open)

type Measured = Pick<ComponentRef<typeof View>, 'measureInWindow'>

interface Page {
  scroll: ComponentRef<typeof ScrollView> | null
  y: number
}
interface PageValue {
  page: RefObject<Page>
  /** Give something room on the page: by default the field somebody types in, above the keyboard. */
  reveal: (what?: Measured | null) => void
}
const PageContext = createContext<PageValue | null>(null)
/** Scrolls a field, or anything given, into sight. Does nothing outside a page that scrolls, and nothing on the web. */
export const useReveal = () => useContext(PageContext)?.reveal

/**
 * Keeps what is inside above the keyboard, buttons at the foot included. It measures where it really is on the screen.
 * React Native's KeyboardAvoidingView takes its place in its parent for that, so under a header the last 100 points,
 * and with them the button, stayed behind the keyboard.
 */
export function KeyboardSafe({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const ref = useRef<ComponentRef<typeof View>>(null)
  const page = useRef<Page>({ scroll: null, y: 0 })
  const [under, setUnder] = useState(0)
  const reveal = useCallback((what?: Measured | null) => {
    const field = what ?? TextInput.State.currentlyFocusedInput()
    const { scroll } = page.current
    if (!NATIVE || !field || !scroll) return
    field.measureInWindow((_x, top, _w, height) => {
      ;(scroll as unknown as ComponentRef<typeof View>).measureInWindow?.((_px, pageTop, _pw, pageHeight) => {
        const by = revealBy({ top, height }, { top: pageTop, height: pageHeight })
        if (by) page.current.scroll?.scrollTo({ y: page.current.y + by, animated: true })
      })
    })
  }, [])
  useEffect(() => {
    if (!NATIVE) return
    let settled: ReturnType<typeof setTimeout> | undefined
    const show = (e: KeyboardEvent) => {
      ref.current?.measureInWindow((_x, top, _w, height) => {
        if (Platform.OS === 'ios') Keyboard.scheduleLayoutAnimation(e)
        setUnder(covered({ top, height }, e.endCoordinates.screenY))
      })
      clearTimeout(settled)
      settled = setTimeout(() => reveal(), (e.duration || 0) + 50)
    }
    const hide = (e: KeyboardEvent) => {
      clearTimeout(settled)
      if (Platform.OS === 'ios') Keyboard.scheduleLayoutAnimation(e)
      setUnder(0)
    }
    // Android says so only once the keyboard is up.
    const subs = Platform.OS === 'ios' ? [Keyboard.addListener('keyboardWillChangeFrame', show), Keyboard.addListener('keyboardWillHide', hide)] : [Keyboard.addListener('keyboardDidShow', show), Keyboard.addListener('keyboardDidHide', hide)]
    return () => {
      clearTimeout(settled)
      subs.forEach((s) => s.remove())
    }
  }, [reveal])
  const value = useMemo(() => ({ page, reveal }), [reveal])
  return (
    <View ref={ref} style={[{ flex: 1 }, style]} collapsable={false}>
      <PageContext.Provider value={value}>
        <Open.Provider value={under > 0}>
          <View style={{ flex: 1, paddingBottom: under }}>{children}</View>
        </Open.Provider>
      </PageContext.Provider>
    </View>
  )
}

/** For every page that scrolls: a drag puts the keyboard away (a number pad has no key for it), a tap still presses. */
export const keyboardScroll: Pick<ScrollViewProps, 'keyboardShouldPersistTaps' | 'keyboardDismissMode'> = {
  keyboardShouldPersistTaps: 'handled',
  keyboardDismissMode: Platform.OS === 'ios' ? 'interactive' : Platform.OS === 'android' ? 'on-drag' : 'none',
}

/** How far a page moves before what stood at its top is gone and its bar says where you are. */
export const PAST_TITLE = 40

/** The page inside a KeyboardSafe. `onPast` hears when the title has left the screen, and when it is back. */
export const PageScroll = forwardRef<ComponentRef<typeof ScrollView>, ScrollViewProps & { onPast?: (past: boolean) => void }>(function PageScroll({ onPast, ...rest }, ref) {
  const page = useContext(PageContext)?.page
  const own = useRef<ComponentRef<typeof ScrollView>>(null)
  const past = useRef(false)
  useImperativeHandle(ref, () => own.current!, [])
  useEffect(() => {
    if (!page) return
    page.current.scroll = own.current
    page.current.y = 0
    return () => {
      page.current.scroll = null
    }
  }, [page])
  if (!NATIVE) return <ScrollView ref={own} {...keyboardScroll} {...rest} />
  return (
    <ScrollView
      ref={own}
      {...keyboardScroll}
      {...rest}
      scrollEventThrottle={16}
      onScroll={(e) => {
        const { y } = e.nativeEvent.contentOffset
        if (page) page.current.y = y
        if (past.current !== y > PAST_TITLE) onPast?.((past.current = y > PAST_TITLE))
      }}
    />
  )
})
