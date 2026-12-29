import { router, useLocalSearchParams } from 'expo-router'
import { useUpdate } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Button, ErrorState } from '../../src/components/ui'
import { config } from '../../src/lib/config'
import { longDate, time } from '../../src/lib/format'
import { MessageView } from '../../src/updates/blocks'

/** One message to the person, in full, as it was written that day: also when the email itself said only that there is one. */
export default function UpdateScreen() {
  const gate = useAuthGate()
  const { id } = useLocalSearchParams<{ id: string }>()
  const q = useUpdate(gate ? '' : (id ?? ''))
  if (gate) return gate
  const u = q.data
  // The button of an email leads here, to the page it is part of. Anywhere else it is worth having.
  const button = u?.message.button && !u.message.button.path.startsWith('/progress') ? u.message.button : null
  return (
    <Screen deep title={u ? u.message.headline.filter(Boolean).join(' ') : q.error ? undefined : 'One moment.'}>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {u ? <MessageView message={u.message} /> : null}
      {button ? <Button label={button.label} onPress={() => router.push(button.path as never)} style={{ alignSelf: 'flex-start' }} /> : null}
      {u ? (
        <Text variant="small" tone="muted">
          {`Written ${longDate(u.at)} at ${time(u.at)}. The numbers are the ones of that day.${config.mode === 'self' ? '' : u.emailed ? ' It was emailed to you.' : ' It was not emailed.'}`}
        </Text>
      ) : null}
    </Screen>
  )
}
