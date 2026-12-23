import { Pressable, View } from 'react-native'
import { router, Stack } from 'expo-router'
import { useMe, useMessages, type MessageRow } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Chip, ErrorState, Loading } from '../src/components/ui'
import { shortDate, time } from '../src/lib/format'
import { Sepia } from '../src/guide/Sepia'
import { useLayout, useTheme } from '../src/theme/ThemeProvider'
import { space } from '../src/theme/tokens'

/**
 * The profile's Sepia mailbox: every letter sent in the person's name and everything that came back, newest first.
 * Also mail that matched no request (a people-search site's confirmation, or mail that failed the sender check), which
 * no request page shows. Read-only: answers to brokers are written by the agent from fixed templates.
 */
export default function Mailbox() {
  const { c } = useTheme()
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
            <View style={{ alignItems: 'flex-start', gap: space.md }}>
              <Sepia pose="envelope" size={96} />
              <Text tone="muted">{address ? 'Nothing yet. Letters appear here as they go out, and replies as they arrive.' : 'There is no mailbox yet. It is created when you set up removal.'}</Text>
            </View>
          ) : null}
          {q.data?.length ? (
            <View style={{ borderTopWidth: 1, borderTopColor: c.line }}>
              {q.data.map((m) => (
                <Line key={m.id} m={m} />
              ))}
            </View>
          ) : null}
        </Screen>
      )}
    </>
  )
}

/** One message: which way it went and when, who with, and how it starts. */
function Line({ m }: { m: MessageRow }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const out = m.direction === 'out'
  const when = `${shortDate(m.at)} ${time(m.at)}`
  const who = m.broker ?? (out ? m.to : m.from)
  return (
    <Pressable role="link" accessibilityLabel={`${out ? 'Sent' : 'Received'} ${shortDate(m.at)}. ${m.subject}`} onPress={() => router.push(`/message/${m.id}`)}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <View style={{ flexDirection: wide ? 'row' : 'column', columnGap: space.xl, rowGap: 2, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: c.line }}>
          <Text variant="micro" tone="muted" style={wide ? { width: 208, lineHeight: 24 } : undefined}>
            {out ? 'Sent' : 'Received'} · {when}
          </Text>
          <View style={{ flex: wide ? 1 : undefined, gap: 2 }}>
            <Text variant="bodyStrong" numberOfLines={1} style={{ textDecorationLine: pressed || hovered ? 'underline' : 'none' }}>
              {who}
            </Text>
            <Text variant="caption" numberOfLines={1}>
              {m.subject || '(no subject)'}
            </Text>
            <Text variant="caption" tone="muted" numberOfLines={1}>
              {m.preview}
            </Text>
            {m.verified === false ? <Chip label="Sender not verified" tone="warn" /> : null}
          </View>
        </View>
      )}
    </Pressable>
  )
}
