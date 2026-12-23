import { router, useLocalSearchParams } from 'expo-router'
import { AuthShell } from '../src/auth/AuthShell'
import { Text } from '../src/components/Text'
import { Button } from '../src/components/ui'
import { config } from '../src/lib/config'

/** After an account is deleted. Outside the auth gate: there is no session any more, and that is the point. */
export default function Goodbye() {
  const params = useLocalSearchParams<{ days?: string; profiles?: string }>()
  const days = Number(params.days) > 0 ? Number(params.days) : 30
  const others = Math.max(0, (Number(params.profiles) || 1) - 1)
  return (
    <AuthShell
      shape="ring"
      title={config.mode === 'self' ? 'Everything is erased.' : 'Your account is deleted.'}
      lead={
        config.mode === 'self' ? (
          // No hosted mailbox and no backups of ours: only what the erase does on this machine.
          'Your data is gone from this copy of Sepia Privacy, and your agent has stopped.'
        ) : (
        <>
          <Text tone="muted" style={{ fontSize: 17, lineHeight: 25 }}>
            {others ? `Your data and the data of the ${others === 1 ? 'person' : `${others} people`} you managed are gone from Sepia. ` : 'Your data is gone from Sepia. '}
            Your agent has stopped and your privacy mailbox is closed.
          </Text>
          <Text tone="muted">Encrypted backups expire on their own within {days} days. Thank you for trusting us with this, and take care.</Text>
        </>
        )
      }
    >
      <Button label={config.mode === 'self' ? 'Start again' : 'Back to the start'} variant="secondary" onPress={() => router.replace('/')} style={{ alignSelf: 'flex-start' }} />
    </AuthShell>
  )
}
