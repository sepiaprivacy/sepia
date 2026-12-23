import { router, useLocalSearchParams } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import { AuthShell } from '../src/auth/AuthShell'
import { useSession } from '../src/auth/session'
import { Text } from '../src/components/Text'
import { Button } from '../src/components/ui'

/**
 * Where the link in a "confirm this address" email lands (GET /api/emails/confirm redirects here). It works signed
 * in or not, because the link is often opened on another device, and it never drops anyone into setup: it says what
 * happened and offers the way back into the app.
 */
export default function EmailConfirmed() {
  const { status } = useLocalSearchParams<{ status?: string }>()
  const session = useSession()
  const qc = useQueryClient()
  const ok = status === 'ok'
  const signedIn = session.status === 'signedIn' || session.status === 'none'
  return (
    <AuthShell
      title={ok ? 'Email confirmed.' : 'This link did not work.'}
      lead={
        ok
          ? 'Letters sent from now on list this address, so brokers can find the records filed under it.'
          : 'It was already used, or a newer link replaced it. Open Sepia Privacy, go to Settings, and send the confirmation again.'
      }
    >
      <Button
        label={signedIn ? 'Back to Sepia Privacy' : 'Open Sepia Privacy'}
        size="lg"
        onPress={() => {
          void qc.invalidateQueries()
          router.replace(signedIn && !ok ? '/settings' : '/')
        }}
        style={{ alignSelf: 'flex-start' }}
      />
      {signedIn || !ok ? null : (
        <Text variant="callout" tone="muted">
          You can also close this page. Nothing else is needed here.
        </Text>
      )}
    </AuthShell>
  )
}
