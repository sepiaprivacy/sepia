import { View } from 'react-native'
import { REPLY_WORDS } from '@sepia/core'
import type { MessageDetail } from '../api'
import { shortDate, time } from '../lib/format'
import { space } from '../theme/tokens'
import { Linked } from './Linked'
import { Sheet } from './Sheet'
import { Chip, Facts, Notice } from './ui'

/** One stored message in full: who, when, whether it passed the sender check, and the text with tappable links. */
export function MessageBody({ m, subject }: { m: MessageDetail; /** Name the subject too, where it is not already the page's title. */ subject?: boolean }) {
  const out = m.direction === 'out'
  const unverified = m.direction === 'in' && m.verified === false
  return (
    <View style={{ gap: space.lg }}>
      <Facts
        items={[
          ...(subject ? [{ k: 'Subject', v: m.subject || '(no subject)' }] : []),
          { k: 'From', v: m.from },
          { k: 'To', v: m.to },
          { k: out ? 'Sent by your agent' : 'Received', v: `${shortDate(m.at)} ${time(m.at)}` },
          ...(m.broker ? [{ k: 'Broker', v: m.broker }] : []),
          ...(m.direction === 'in' ? [{ k: 'Sender', v: <Chip label={unverified ? 'Not verified' : 'Verified'} tone={unverified ? 'warn' : 'good'} /> }] : []),
          ...(m.classifiedAs ? [{ k: 'Read as', v: REPLY_WORDS[m.classifiedAs] }] : []),
        ]}
      />
      {unverified ? (
        <Notice tone="warn">
          This message did not pass the sender check, so your agent did not act on it. It may not be from a broker at all. Be careful with its links, and never send anyone an ID or a password.
        </Notice>
      ) : null}
      <Sheet padded>
        <Linked text={m.text || '(empty message)'} caution={unverified} />
      </Sheet>
    </View>
  )
}
