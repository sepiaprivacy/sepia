import { memo, useState } from 'react'
import { FlatList, Pressable, RefreshControl, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { router, Stack } from 'expo-router'
import { useMe, useMessages, type MessageRow } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { Empty } from '../src/components/Empty'
import { PAST_TITLE } from '../src/components/KeyboardSafe'
import { Screen, usePastTitle } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { Chip, ErrorState, Loading } from '../src/components/ui'
import { shortDate, time } from '../src/lib/format'
import { NATIVE } from '../src/lib/platform'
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
  const subtitle = address ? `Everything sent from and received at ${address}.` : 'Letters sent in your name and the replies to them.'
  return (
    <>
      <Stack.Screen options={{ title: 'Mailbox' }} />
      {q.isPending ? (
        <Loading label="Loading the mailbox" />
      ) : NATIVE && q.data?.length ? (
        <Letters rows={q.data} subtitle={subtitle} error={q.error} since={q.dataUpdatedAt} refetch={q.refetch} />
      ) : (
        <Screen width="column" topInset={false} onRefresh={() => q.refetch()} title="Mailbox" subtitle={subtitle}>
          {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
          {q.data && q.data.length === 0 ? (
            <Empty pose="envelope">{address ? 'Nothing yet. Letters appear here as they go out, and replies as they arrive.' : 'There is no mailbox yet. It is created when you set up removal.'}</Empty>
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

const rowKey = (m: MessageRow) => m.id
const renderRow = ({ item }: { item: MessageRow }) => <Line m={item} />

/** The same page on a phone, drawing only the lines near the screen: a mailbox holds hundreds after a few weeks. */
function Letters({ rows, subtitle, error, since, refetch }: { rows: MessageRow[]; subtitle: string; error: unknown; since: number; refetch: () => Promise<unknown> }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const insets = useSafeAreaInsets()
  const { past, onPast } = usePastTitle(false)
  const [refreshing, setRefreshing] = useState(false)
  return (
    <FlatList
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingTop: space.sm, paddingHorizontal: wide ? space.xxxl : space.lg, paddingBottom: insets.bottom + space.xxxl }}
      data={rows}
      keyExtractor={rowKey}
      renderItem={renderRow}
      initialNumToRender={10}
      windowSize={11}
      scrollEventThrottle={16}
      onScroll={(e) => {
        const now = e.nativeEvent.contentOffset.y > PAST_TITLE
        if (now !== past) onPast?.(now)
      }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={c.brand}
          colors={[c.brand]}
          onRefresh={async () => {
            setRefreshing(true)
            await refetch()
            setRefreshing(false)
          }}
        />
      }
      ListHeaderComponent={
        <View style={{ gap: space.xxl, borderBottomWidth: 1, borderBottomColor: c.line, paddingBottom: space.xxl }}>
          <View style={{ gap: space.sm }}>
            <Text variant="title">Mailbox</Text>
            <Text tone="muted">{subtitle}</Text>
          </View>
          {error ? <ErrorState error={error} since={since} onRetry={() => void refetch()} /> : null}
        </View>
      }
    />
  )
}

/** One message: which way it went and when, who with, and how it starts. */
const Line = memo(function Line({ m }: { m: MessageRow }) {
  const { c } = useTheme()
  const { wide } = useLayout()
  const out = m.direction === 'out'
  const when = `${shortDate(m.at)} ${time(m.at)}`
  const who = m.broker ?? (out ? m.to : m.from)
  return (
    <Pressable role="link" accessibilityLabel={NATIVE ? `${who}. ${out ? 'Sent' : 'Received'} ${shortDate(m.at)}. ${m.subject}${m.verified === false ? '. Sender not verified' : ''}` : `${out ? 'Sent' : 'Received'} ${shortDate(m.at)}. ${m.subject}`} onPress={() => router.push(`/message/${m.id}`)}>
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
})
