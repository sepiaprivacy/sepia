import { Pressable, View } from 'react-native'
import { router, Stack } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useMe, useMessages, type MessageRow } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Card, Chip, ErrorState, Loading } from '../src/components/ui'
import { shortDate, time } from '../src/lib/format'
import { useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/**
 * The profile's Sepia mailbox: every letter sent in the person's name and everything that came back, newest first.
 * Also mail that matched no request (a people-search site's confirmation, or mail that failed the sender check), which
 * no request page shows. Read-only: answers to brokers are written by the agent from fixed templates.
 */
export default function Mailbox() {
  const gate = useAuthGate()
  const me = useMe(!gate)
  const q = useMessages()
  if (gate) return gate
  const address = me.data?.customer?.mailbox
  return (
    <>
      <Stack.Screen options={{ title: 'Mailbox' }} />
      {q.isPending ? (
        <Loading label="Loading the mailbox" />
      ) : (
        <Screen width="column" topInset={false} onRefresh={() => q.refetch()} title="Mailbox" subtitle={address ? `Everything sent from and received at ${address}.` : 'Letters sent in your name and the replies to them.'}>
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          {q.data && q.data.length === 0 ? (
            <Card>
              <Text tone="muted">{address ? 'Nothing yet. Letters appear here as they go out, and replies as they arrive.' : 'There is no mailbox yet. It is created when you set up removal.'}</Text>
            </Card>
          ) : null}
          {q.data?.length ? (
            <Card padded={false}>
              {q.data.map((m, i) => (
                <Line key={m.id} m={m} last={i === q.data!.length - 1} />
              ))}
            </Card>
          ) : null}
        </Screen>
      )}
    </>
  )
}

function Line({ m, last }: { m: MessageRow; last: boolean }) {
  const { c } = useTheme()
  const out = m.direction === 'out'
  return (
    <Pressable
      role="link"
      accessibilityLabel={`${out ? 'Sent' : 'Received'} ${shortDate(m.at)}. ${m.subject}`}
      onPress={() => router.push(`/message/${m.id}`)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', gap: space.md, alignItems: 'flex-start', padding: space.md, paddingHorizontal: space.lg, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line, backgroundColor: pressed || hovered ? c.sunken : 'transparent' })}
    >
      <Ionicons name={out ? 'arrow-up-circle' : 'arrow-down-circle'} size={20} color={out ? c.brand : c.group.waiting} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {m.broker ?? (out ? m.to : m.from)}
        </Text>
        <Text variant="callout" numberOfLines={1}>
          {m.subject || '(no subject)'}
        </Text>
        <Text variant="caption" tone="muted" numberOfLines={2}>
          {m.preview}
        </Text>
        {m.verified === false ? <Chip label="Sender not verified" tone="warn" /> : null}
      </View>
      <Text variant="caption" tone="faint">
        {shortDate(m.at)} {time(m.at)}
      </Text>
    </Pressable>
  )
}
