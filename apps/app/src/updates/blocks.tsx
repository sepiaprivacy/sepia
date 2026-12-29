import { View } from 'react-native'
import type { UpdateLine, UpdateMessage, UpdateSection } from '@sepia/contracts'
import { Text } from '../components/Text'
import { nf } from '../lib/format'
import { useLayout } from '../theme/ThemeProvider'

// A message as the app shows it: the same words, in the same order, as the email (apps/api/src/notice-email.ts), without its drawing.

const said = (l: UpdateLine) => (l.was !== undefined ? `${l.text}: ${nf(l.was)} on day one, ${l.n === null ? '' : nf(l.n)} today` : `${l.label ? `${l.label}: ` : ''}${l.n === null ? '' : `${nf(l.n)}${l.of ? ` of ${nf(l.of)}` : ''} `}${l.text}`)

/** Numbers and what they count, each a line of words. */
export function Lines({ lines }: { lines: UpdateLine[] }) {
  return (
    <View role="list" style={{ gap: 8 }}>
      {lines.map((l, i) => (
        <Text key={i} role="listitem">
          {said(l)}
        </Text>
      ))}
    </View>
  )
}

const Block = ({ section: s }: { section: UpdateSection }) => (
  <View style={{ gap: 8 }}>
    {s.title ? (
      <Text variant="heading" aria-level={2}>
        {s.title}
      </Text>
    ) : null}
    <Lines lines={s.lines} />
  </View>
)

/** The words of a whole message, without its headline: that is the page's own sentence. */
export function MessageView({ message: m }: { message: UpdateMessage }) {
  const { wide } = useLayout()
  return (
    <View style={{ gap: wide ? 36 : 28 }}>
      {m.intro || m.paragraphs.length ? (
        <View style={{ gap: 14 }}>
          {[m.intro, ...m.paragraphs].filter(Boolean).map((p) => (
            <Text key={p}>{p}</Text>
          ))}
        </View>
      ) : null}
      {m.sections.map((s) => (
        <Block key={s.title} section={s} />
      ))}
      {m.after?.map((t) => (
        <Text key={t} variant="small" tone="muted">
          {t}
        </Text>
      ))}
    </View>
  )
}
