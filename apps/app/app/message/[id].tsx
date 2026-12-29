import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMessage } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { MessageBody } from '../../src/components/MessageBody'
import { Screen } from '../../src/components/Screen'
import { ErrorState, Link } from '../../src/components/ui'
import { brandName, time } from '../../src/lib/format'
import { Day } from '../../src/lib/say'

/** One letter or reply, in full. */
export default function MessageScreen() {
  const gate = useAuthGate()
  const { id } = useLocalSearchParams<{ id: string }>()
  const q = useMessage(gate ? '' : (id ?? ''))
  if (gate) return gate
  const m = q.data
  const who = m ? (m.broker ? brandName(m.broker) : m.direction === 'out' ? m.to : m.from) : ''
  return (
    <>
      <Stack.Screen options={{ title: 'The message' }} />
      <Screen deep title={m ? (m.direction === 'out' ? `Our letter to ${who}.` : `${who} wrote this.`) : q.error ? undefined : 'One moment.'} lead={m ? `${Day(m.at)}, ${time(m.at)}.` : undefined} ink={m ? <MessageBody m={m} /> : undefined} inkLabel="The message" onRefresh={() => q.refetch()}>
        {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt || undefined} onRetry={() => void q.refetch()} /> : null}
        {m?.ref ? <Link label="The whole request" onPress={() => router.push(`/request/${m.ref}`)} style={{ marginTop: -12 }} /> : null}
      </Screen>
    </>
  )
}
