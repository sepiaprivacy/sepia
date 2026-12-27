import { router, useLocalSearchParams } from 'expo-router'
import { AuthShell } from '../src/auth/AuthShell'
import { Button } from '../src/components/ui'
import { Lead } from '../src/ink/Frame'
import { config } from '../src/lib/config'

/** After an account is deleted. Outside the auth gate: there is no session any more, and that is the point. */
export default function Goodbye() {
  const params = useLocalSearchParams<{ days?: string; profiles?: string }>()
  const days = Number(params.days) > 0 ? Number(params.days) : 30
  const others = Math.max(0, (Number(params.profiles) || 1) - 1)
  return (
    <AuthShell
      shape="ring"
      title={config.mode === 'self' ? 'Everything' : 'Your account'}
      quiet={config.mode === 'self' ? 'is erased.' : 'is deleted.'}
      lead={
        config.mode === 'self' ? (
          // No hosted mailbox and no backups of ours: only what the erase does on this machine.
          'Your data is gone from this copy of Sepia Privacy, and your agent has stopped.'
        ) : (
        <>
          <Lead>
            {others ? `Your data and the data of the ${others === 1 ? 'person' : `${others} people`} you managed are gone from Sepia. ` : 'Your data is gone from Sepia. '}
            Your agent has stopped and your privacy mailbox is closed.
          </Lead>
          <Lead>Encrypted backups expire on their own within {days} days. Thank you for trusting us with this, and take care.</Lead>
        </>
        )
      }
      footer={<Button label={config.mode === 'self' ? 'Start again' : 'Back to the start'} size="lg" variant="secondary" onPress={() => router.replace('/')} />}
    />
  )
}
