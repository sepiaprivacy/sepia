import { Platform, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { underButtons } from '../lib/bars'
import { useTheme } from '../theme/ThemeProvider'

/** The page's own colour behind Android's three buttons, nearly solid, over whatever scrolls there. Nothing anywhere else. */
export function UnderButtons() {
  const { c } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const height = underButtons({ os: Platform.OS, bottom })
  return height ? <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height, backgroundColor: c.bg, opacity: 0.94 }} /> : null
}
