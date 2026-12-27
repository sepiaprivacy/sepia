import { useRef, type ReactNode } from 'react'
import { Modal, PanResponder, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import Animated, { SlideInDown, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import { NATIVE } from '../lib/platform'
import { useTheme } from '../theme/ThemeProvider'

/**
 * A dialog over the page. The dimmed page behind it closes it too, but stands beside the dialog and not around it: on
 * iOS a pressable is one thing to VoiceOver, whatever is inside, so buttons in a dialog wrapped by one could not be
 * reached. The two-finger "escape" of VoiceOver and Android's back close it.
 */
export function Overlay({ visible, onClose, label, role = 'dialog', style, boxStyle, children }: { visible: boolean; onClose: () => void; label?: string; role?: 'dialog' | 'alertdialog'; /** Where the dialog stands on the screen. */ style?: StyleProp<ViewStyle>; boxStyle?: StyleProp<ViewStyle>; children: ReactNode }) {
  const { c } = useTheme()
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={[{ flex: 1, alignItems: 'center' }, style]}>
        <View role={role} aria-modal accessibilityViewIsModal aria-label={label} onAccessibilityEscape={onClose} style={[{ zIndex: 1, width: '100%', backgroundColor: c.surface, borderWidth: 1, borderColor: c.line }, boxStyle]}>
          {children}
        </View>
        {/* After the dialog, and drawn under it: a browser puts the keyboard on the first thing in here. */}
        <Pressable accessible={false} aria-hidden focusable={false} tabIndex={-1} importantForAccessibility="no" onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: c.overlay }]} />
      </View>
    </Modal>
  )
}

/** A pull this long, or a quick one, puts a sheet away. */
const AWAY = 80

/**
 * A dialog that stands at the foot of a phone's screen: it comes up from there, and a pull down puts it away, as sheets
 * do. With reduced motion it only appears. In a browser it is an Overlay like any other.
 */
export function BottomSheet({ visible, onClose, label, style, boxStyle, children }: { visible: boolean; onClose: () => void; label: string; style?: StyleProp<ViewStyle>; boxStyle?: StyleProp<ViewStyle>; children: ReactNode }) {
  const reduced = useReducedMotion()
  const y = useSharedValue(0)
  const moved = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }))
  const close = useRef(onClose)
  close.current = onClose
  const pull = useRef(
    PanResponder.create({
      // Only a clear pull down: a press on a line, or a small slip of the finger, still belongs to the line.
      onMoveShouldSetPanResponder: (_e, g) => g.dy > 8 && g.dy > Math.abs(g.dx),
      onPanResponderMove: (_e, g) => {
        y.value = Math.max(0, g.dy)
      },
      onPanResponderRelease: (_e, g) => {
        if (g.dy > AWAY || g.vy > 0.8) close.current()
        y.value = withTiming(0, { duration: 180 })
      },
      onPanResponderTerminate: () => {
        y.value = withTiming(0, { duration: 180 })
      },
    }),
  ).current
  if (!NATIVE) {
    return (
      <Overlay visible={visible} onClose={onClose} label={label} style={style} boxStyle={boxStyle}>
        {children}
      </Overlay>
    )
  }
  return (
    <Overlay visible={visible} onClose={onClose} label={label} style={style} boxStyle={{ maxWidth: 480, borderWidth: 0, backgroundColor: 'transparent' }}>
      <Animated.View entering={reduced ? undefined : SlideInDown.duration(240)}>
        <Animated.View {...pull.panHandlers} style={[boxStyle, moved]}>
          {children}
        </Animated.View>
      </Animated.View>
    </Overlay>
  )
}
