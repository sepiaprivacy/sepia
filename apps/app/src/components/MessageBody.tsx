import { View } from 'react-native'
import { REPLY_WORDS } from '@sepia/core'
import type { MessageDetail } from '../api'
import { LetterSheet } from '../frame/sheets'
import { Linked } from './Linked'
import { Text } from './Text'

/** The web addresses in a mail, each to press: the mail itself is shown exactly as it came. */
const LINK = /https:\/\/[^\s<>"'`)\]]*[^\s<>"'`)\].,;:!?]/g

/** One mail in full, on the ink: as it was sent or came, whether it passed the sender check, and the links in it. */
export function MessageBody({ m, brief }: { m: MessageDetail; /** Beside a question about it: what it is taken for stands there. */ brief?: boolean }) {
  const unverified = m.direction === 'in' && m.verified === false
  const links = [...new Set(m.text?.match(LINK) ?? [])].slice(0, 6)
  return (
    <View style={{ gap: 14 }}>
      {unverified ? (
        // Our own words stand over the sheet, so they are never taken for part of the mail.
        <Text role="note">This mail did not pass the check that it came from who it says, so nothing was done with it. It may not be from a company at all. Be careful with its links, and never send anyone an ID or a password.</Text>
      ) : null}
      <LetterSheet from={m.from} to={m.to} at={m.at} received={m.direction === 'in'} subject={m.subject || '(no subject)'} text={m.text || '(empty message)'} whole brief={brief} />
      {m.direction === 'in' && !unverified && !brief ? (
        <Text variant="small" tone="muted">
          {`It passed the check that it came from this sender.${m.classifiedAs ? ` We read it as: ${REPLY_WORDS[m.classifiedAs]}.` : ''}`}
        </Text>
      ) : null}
      {links.length ? <Linked text={`${links.length === 1 ? 'The link' : 'The links'} in it: ${links.join('  ')}`} tone="muted" caution={unverified} /> : null}
    </View>
  )
}
