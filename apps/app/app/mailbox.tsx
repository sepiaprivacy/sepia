import { useState } from 'react'
import { View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import type { MessageRow } from '@sepia/contracts'
import { useMe, useMessage, useMessages } from '../src/api'
import { useAuthGate } from '../src/auth/guard'
import { MessageBody } from '../src/components/MessageBody'
import { Screen } from '../src/components/Screen'
import { Text } from '../src/components/Text'
import { ErrorState, Link, Segmented } from '../src/components/ui'
import { Cap } from '../src/frame/sheets'
import { Statement, Statements } from '../src/frame/Statement'
import { brandName, nf, time } from '../src/lib/format'
import { Day } from '../src/lib/say'
import { People } from '../src/profile/People'

const MORE = 40

/**
 * Every letter we sent and everything that came back, by date. Also mail that belongs to no request (a site's confirmation, or mail that
 * failed the sender check), which no report shows. Read-only: answers to companies are written from fixed texts.
 */
export default function Mailbox() {
  const gate = useAuthGate()
  const asked = useLocalSearchParams<{ show?: string }>().show
  const me = useMe(!gate)
  const q = useMessages()
  const [show, setShow] = useState<'all' | 'unplaced'>(asked === 'unplaced' ? 'unplaced' : 'all')
  const [n, setN] = useState(MORE)
  if (gate) return gate
  const address = me.data?.customer?.mailbox
  const all = q.data ?? []
  const loose = all.filter((m) => !m.ref)
  const rows = show === 'unplaced' ? loose : all
  const shown = rows.slice(0, n)
  return (
    <Screen
      deep
      top={<People />}
      title={q.isPending ? 'One moment.' : show === 'unplaced' ? 'Mail we could not place.' : 'Every letter and every reply.'}
      lead={q.data && !all.length ? (address ? 'Nothing yet. Letters stand here as they go out, and replies as they come.' : 'The mailbox we keep for you is made when you finish setup.') : address ? `Sent from and received at ${address}, so that companies have no reason to write to your own inbox.` : undefined}
      first={shown[0]?.id ?? null}
      proof={rows.length ? (id) => <Mail row={rows.find((m) => m.id === id)} /> : undefined}
      inkLabel="The message"
      onRefresh={() => q.refetch()}
    >
      {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt || undefined} onRetry={() => void q.refetch()} /> : null}
      {loose.length ? <Segmented label="Which mail" value={show} onChange={(s) => (setShow(s), setN(MORE))} options={[{ id: 'all', label: 'All' }, { id: 'unplaced', label: 'Could not place' }]} /> : null}
      <View style={{ gap: 12 }}>
        <Statements>
          {shown.map((m) => (
            <Statement key={m.id} id={m.id} title={who(m)} detail={`${m.direction === 'out' ? 'Sent' : 'Came'} ${Day(m.at).replace(/^(Today|Yesterday)$/, (x) => x.toLowerCase())}, ${time(m.at)}.${m.ref ? '' : ` ${m.subject || '(no subject)'}.`}${m.verified === false ? ' The sender could not be checked.' : ''}`} />
          ))}
        </Statements>
        {rows.length > n ? <Link role="button" label={`Show ${nf(Math.min(MORE, rows.length - n))} more`} onPress={() => setN(n + MORE)} /> : null}
        {q.data && all.length && !rows.length ? <Text tone="muted">Every message belongs to a request.</Text> : null}
      </View>
    </Screen>
  )
}

const who = (m: MessageRow): string => (m.broker ? brandName(m.broker) : m.direction === 'out' ? m.to : m.from)

/** The message itself, loaded when it is opened. */
function Mail({ row }: { row: MessageRow | undefined }) {
  const q = useMessage(row?.id ?? '')
  if (!row) return null
  return (
    <View>
      <Cap title={who(row)}>{`${Day(row.at)}, ${time(row.at)}`}</Cap>
      {q.data ? <MessageBody m={q.data} /> : <Text tone="muted">{q.error ? 'The message could not be loaded. Try again later.' : 'One moment.'}</Text>}
    </View>
  )
}
