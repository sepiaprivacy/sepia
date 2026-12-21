import { View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Text } from '../src/components/Text'
import { Button } from '../src/components/ui'
import { Sepia } from '../src/guide/Sepia'
import { config } from '../src/lib/config'
import { useTheme } from '../src/theme/ThemeProvider'
import { maxColumnWidth, space } from '../src/theme/tokens'

/** After an account is deleted. Outside the auth gate: there is no session any more, and that is the point. */
export default function Goodbye() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{ days?: string; profiles?: string }>()
  const days = Number(params.days) > 0 ? Number(params.days) : 30
  const others = Math.max(0, (Number(params.profiles) || 1) - 1)
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.xl, paddingHorizontal: space.xl }}>
      <View style={{ width: '100%', maxWidth: maxColumnWidth, alignItems: 'center', gap: space.lg }}>
        <Sepia pose="camouflage" size={140} />
        <Text variant="title" center role="heading">
          {config.mode === 'self' ? 'Everything is erased' : 'Your account is deleted'}
        </Text>
        <Text tone="muted" center>
          {others ? `Your data and the data of the ${others === 1 ? 'person' : `${others} people`} you managed are gone from Sepia. ` : 'Your data is gone from Sepia. '}
          Your agent has stopped and your privacy mailbox is closed.
        </Text>
        <Text variant="callout" tone="faint" center>
          Encrypted backups expire on their own within {days} days. Thank you for trusting us with this, and take care.
        </Text>
        <Button label={config.mode === 'self' ? 'Start again' : 'Back to the start'} variant="secondary" onPress={() => router.replace('/')} style={{ alignSelf: 'center', marginTop: space.md }} />
      </View>
    </View>
  )
}
