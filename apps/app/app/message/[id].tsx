import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMessage } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { MessageBody } from '../../src/components/MessageBody'
import { Screen } from '../../src/components/Screen'
import { Button, Card, ErrorState, Loading } from '../../src/components/ui'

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
        <Screen width="column" topInset={false} onRefresh={() => q.refetch()}>
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          {q.data ? (
            <>
              <Card>
                <MessageBody m={q.data} />
              </Card>
              {q.data.ref ? <Button label="Open the request this belongs to" variant="secondary" icon="arrow-forward" onPress={() => router.push(`/request/${q.data!.ref}`)} style={{ alignSelf: 'flex-start' }} /> : null}
            </>
          ) : null}
        </Screen>
      )}
    </>
  )
}
