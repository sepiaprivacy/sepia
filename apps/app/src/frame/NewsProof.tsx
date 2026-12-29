import { View } from 'react-native'
import { router } from 'expo-router'
import type { ProofItem } from '@sepia/contracts'
import { useMessage } from '../api'
import { Text } from '../components/Text'
import { Actions, Link } from '../components/ui'
import { brandName } from '../lib/format'
import { onDay, Day } from '../lib/say'
import { LetterSheet, Marked, Shown, TextSheet, usePad } from './sheets'

/** What the newest thing is, in one line over its sheet. */
export function proofSaid(p: ProofItem, name: string | null, now = Date.now()): string {
  const who = brandName(p.who)
  if (p.kind === 'reply') return `${who} wrote this ${onDay(p.at, now)}.`
  if (p.kind === 'letter') return `We sent this to ${who} ${onDay(p.at, now)}, in ${name ? `${name}’s` : 'your'} name.`
  if (p.kind === 'form') return `We sent this form ${onDay(p.at, now)}, to ${who}.`
  return p.said === 'checked' ? `${who}, ${onDay(p.at, now)}. This page used to show ${name ?? 'you'}.` : `${who}, ${onDay(p.at, now)}.`
}

/** The proof of something new, as itself: the mail, or the picture of the page. */
export function NewsProof({ proof: p, name = null, more, links = true, brief }: { proof: ProofItem; name?: string | null; more?: 0 | 1 | 2; links?: boolean; /** Of a mail only whom it is from and when. */ brief?: boolean }) {
  const pad = usePad()
  const mail = p.kind === 'reply' || p.kind === 'letter'
  const q = useMessage(mail ? p.id : '')
  const whole = p.kind === 'page' ? `/removal/${p.id}` : p.ref ? `/request/${p.ref}` : null
  const label = p.kind === 'page' ? (p.said === 'checked' ? 'Before and after' : 'What happened there') : 'The whole request'
  return (
    <View>
      {mail && q.data ? (
        <LetterSheet from={q.data.from} to={q.data.to} at={q.data.at} received={p.kind === 'reply'} subject={q.data.subject} text={q.data.text} marks={p.quote ? [p.quote] : []} more={more} brief={brief} />
      ) : (
        <TextSheet more={more}>
          <View style={{ gap: 12 }}>
            <Text>{p.text}</Text>
            {p.quote ? <Marked mono text={p.quote} marks={[p.quote]} /> : null}
            {(p.after ?? p.picture) && !mail ? (
              <View style={{ marginHorizontal: -pad, marginBottom: -26 }}>
                <Shown path={(p.after ?? p.picture)!} label={p.after ? `The page on ${p.who} when we opened it again` : `The page on ${p.who}`} before={<Text variant="small" tone="muted" style={{ paddingHorizontal: pad, paddingBottom: 10 }}>{p.after ? `When we opened it again. ${Day(p.at)}.` : p.said === 'checked' ? 'The page while it was up.' : 'The page as we saw it.'}</Text>} />
              </View>
            ) : null}
          </View>
        </TextSheet>
      )}
      {links && whole ? (
        <Actions>
          <Link label={label} onPress={() => router.push(whole as never)} style={{ marginTop: 12 }} />
        </Actions>
      ) : null}
    </View>
  )
}
