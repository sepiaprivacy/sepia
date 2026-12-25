import { createContext, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Keyboard, Platform, View, type KeyboardEvent, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native'
import { covered } from '../lib/keyboard'

const Open = createContext(false)
/** Is the keyboard over this page? Then the room kept free for the home indicator is under it. */
export const useKeyboardOpen = () => useContext(Open)

/**
 * Keeps what is inside above the keyboard, buttons at the foot included. It measures where it really is on the screen.
 * React Native's KeyboardAvoidingView takes its place in its parent for that, so under a header the last 100 points,
 * and with them the button, stayed behind the keyboard.
 */
export function KeyboardSafe({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const ref = useRef<ComponentRef<typeof View>>(null)
  const [under, setUnder] = useState(0)
  useEffect(() => {
    if (Platform.OS === 'web') return
    const show = (e: KeyboardEvent) =>
      ref.current?.measureInWindow((_x, top, _w, height) => {
        if (Platform.OS === 'ios') Keyboard.scheduleLayoutAnimation(e)
        setUnder(covered({ top, height }, e.endCoordinates.screenY))
      })
    const hide = (e: KeyboardEvent) => {
      if (Platform.OS === 'ios') Keyboard.scheduleLayoutAnimation(e)
      setUnder(0)
    }
    // Android says so only once the keyboard is up.
    const subs = Platform.OS === 'ios' ? [Keyboard.addListener('keyboardWillChangeFrame', show), Keyboard.addListener('keyboardWillHide', hide)] : [Keyboard.addListener('keyboardDidShow', show), Keyboard.addListener('keyboardDidHide', hide)]
    return () => subs.forEach((s) => s.remove())
  }, [])
  return (
    <View ref={ref} style={[{ flex: 1 }, style]} collapsable={false}>
      <Open.Provider value={under > 0}>
        <View style={{ flex: 1, paddingBottom: under }}>{children}</View>
      </Open.Provider>
    </View>
  )
}

/** For every page that scrolls: a drag puts the keyboard away (a number pad has no key for it), a tap still presses. */
export const keyboardScroll: Pick<ScrollViewProps, 'keyboardShouldPersistTaps' | 'keyboardDismissMode'> = {
  keyboardShouldPersistTaps: 'handled',
  keyboardDismissMode: Platform.OS === 'ios' ? 'interactive' : Platform.OS === 'android' ? 'on-drag' : 'none',
}
