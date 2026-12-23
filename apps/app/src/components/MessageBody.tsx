import { View } from 'react-native'
import { REPLY_WORDS } from '@sepia/core'
import type { MessageDetail } from '../api'
import { shortDate, time } from '../lib/format'
import { useTheme } from '../theme/ThemeProvider'
import { radius, space } from '../theme/tokens'
import { Linked } from './Linked'
import { Text } from './Text'
import { Chip, Notice } from './ui'

/** One stored message in full: who, when, the text with tappable links, and whether it passed the sender check. */
export function MessageBody({ m }: { m: MessageDetail }) {
  const { c } = useTheme()
  const out = m.direction === 'out'
  const unverified = m.direction === 'in' && m.verified === false
  return (
    <View style={{ gap: space.md }}>
      <View style={{ gap: 4 }}>
        <Text variant="bodyStrong" selectable>
          {m.subject || '(no subject)'}
        </Text>
        <Text variant="caption" tone="muted" selectable>
          {out ? 'Sent by your agent' : 'Received'} {shortDate(m.at)} {time(m.at)}
        </Text>
        <Text variant="caption" tone="faint" selectable>
          From {m.from} to {m.to}
        </Text>
        <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap', marginTop: 4 }}>
          {m.broker ? <Chip label={m.broker} icon="business-outline" /> : null}
          {m.direction === 'in' ? <Chip label={unverified ? 'Sender not verified' : 'Sender verified'} tone={unverified ? 'warn' : 'good'} /> : null}
          {m.classifiedAs ? <Chip label={`Read as: ${REPLY_WORDS[m.classifiedAs]}`} icon="reader-outline" /> : null}
        </View>
      </View>
      {unverified ? (
        <Notice tone="warn" icon="alert-circle-outline">
          This message did not pass the sender check, so your agent did not act on it. It may not be from a broker at all. Be careful with its links, and never send anyone an ID or a password.
        </Notice>
      ) : null}
      <View style={{ backgroundColor: c.sunken, borderRadius: radius.md, padding: space.md }}>
        <Linked text={m.text || '(empty message)'} caution={unverified} />
      </View>
    </View>
  )
}
