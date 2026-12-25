import type { ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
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
