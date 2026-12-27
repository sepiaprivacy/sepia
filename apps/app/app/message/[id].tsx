import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMessage } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { MessageBody } from '../../src/components/MessageBody'
import { Screen } from '../../src/components/Screen'
import { ArrowLink, ErrorState, Loading } from '../../src/components/ui'

/** One message from the profile's Sepia mailbox, in full. */
export default function MessageScreen() {
  const gate = useAuthGate()
  const { id } = useLocalSearchParams<{ id: string }>()
  const q = useMessage(gate ? '' : (id ?? ''))
  if (gate) return gate
  return (
    <>
      <Stack.Screen options={{ title: 'Message' }} />
      {q.isPending ? (
        <Loading label="Loading the message" />
      ) : (
        <Screen width="reading" topInset={false} title={q.data ? q.data.subject || '(no subject)' : undefined} onRefresh={() => q.refetch()}>
          {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
          {q.data ? (
            <>
              <MessageBody m={q.data} />
              {q.data.ref ? <ArrowLink label="Open the request this belongs to" onPress={() => router.push(`/request/${q.data!.ref}`)} /> : null}
            </>
          ) : null}
        </Screen>
      )}
    </>
  )
}
