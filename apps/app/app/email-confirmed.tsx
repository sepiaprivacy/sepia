import { View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import { useSession } from '../src/auth/session'
import { Text } from '../src/components/Text'
import { Button } from '../src/components/ui'
import { Sepia } from '../src/guide/Sepia'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/**
 * Where the link in a "confirm this address" email lands (GET /api/emails/confirm redirects here). It works signed
 * in or not, because the link is often opened on another device, and it never drops anyone into setup: it says what
 * happened and offers the way back into the app.
 */
export default function EmailConfirmed() {
  const { c } = useTheme()
  const { status } = useLocalSearchParams<{ status?: string }>()
  const session = useSession()
  const qc = useQueryClient()
  const ok = status === 'ok'
  const signedIn = session.status === 'signedIn' || session.status === 'none'
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', padding: space.xl }}>
      <View style={{ maxWidth: 440, width: '100%', alignItems: 'center', gap: space.lg }}>
        <Sepia pose={ok ? 'envelope' : 'thinking'} size={130} />
        <Text variant="title" center role="heading">
          {ok ? 'Email confirmed.' : 'This link did not work.'}
        </Text>
        <Text tone="muted" center>
          {ok
            ? 'Letters sent from now on list this address, so brokers can find the records filed under it.'
            : 'It was already used, or a newer link replaced it. Open Sepia, go to Settings, and send the confirmation again.'}
        </Text>
        <Button
          label={signedIn ? 'Back to Sepia' : 'Open Sepia'}
          icon="arrow-forward"
          onPress={() => {
            void qc.invalidateQueries()
            router.replace(signedIn && !ok ? '/settings' : '/')
          }}
        />
        {signedIn ? null : (
          <Text variant="caption" tone="faint" center>
            You can also close this page. Nothing else is needed here.
          </Text>
        )}
      </View>
    </View>
  )
}
