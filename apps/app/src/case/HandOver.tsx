import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { useMutation } from '@tanstack/react-query'
import { HANDOVER_ANSWERS, LISTING_ANSWERS, type Task } from '@sepia/contracts'
import { api, useRefresh } from '../api'
import { Answered, Wrong } from '../frame/Answered'
import { Linked, useOpenLink } from '../components/Linked'
import { Text } from '../components/Text'
import { Actions, Button, Dashes, Field, Link } from '../components/ui'
import { haptics } from '../lib/haptics'
import { NATIVE } from '../lib/platform'
import { outbox, useOutbox } from '../lib/undo'
import { optionLabel } from '../lib/words'
import { useDependentName } from '../profile/ProfileProvider'
import { useLayout } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'

/** Something there is little reason to look at, closed until somebody asks for it. */
export function Fold({ label, quiet, children }: { label: string; quiet?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <View style={{ gap: space.md }}>
      <Link role="button" label={label} expanded={open} quiet={quiet} onPress={() => setOpen(!open)} />
      {open ? children : null}
    </View>
  )
}

/**
 * A step only the person's own browser can take: what to do in one line, one button that opens the page, and one place to
 * hand in what they found or to say that it is done. The card's reason and what each answer leads to are one press away.
 */
export function HandOver({ task, how, onDone }: { task: Task; /** The instruction in short. Null: the card's own text is the instruction. */ how: string | null; onDone: (r: { answer: string | null; next: string }) => void }) {
  const refresh = useRefresh()
  const openLink = useOpenLink()
  const name = useDependentName()
  const { wide, large } = useLayout()
  // Until the page was opened, the answers are quiet: there is nothing to say yet. They stay in reach for who comes back later.
  const [opened, setOpened] = useState(false)
  const [found, setFound] = useState(false)
  const [url, setUrl] = useState('')
  const h = task.handover
  const settled = async (r: { answer: string | null; next: string }) => {
    haptics.success()
    onDone(r)
    await refresh()
  }
  const resolve = useMutation({
    mutationFn: (answer: string) => outbox.hold(task.id, answer, () => api.resolveTask(task.id, answer)),
    onSuccess: (_t, answer) => settled({ answer, next: task.outcomes?.[answer] ?? 'We take it from here.' }),
  })
  const paste = useMutation({
    mutationFn: () => api.pasteListing(task.id, url.trim()),
    onSuccess: () => settled({ answer: null, next: 'Thank you. We check that page. If it may be you, we ask you before anything is sent.' }),
  })
  const held = useOutbox().answers.get(task.id)
  const busy = resolve.isPending || paste.isPending
  if (task.status !== 'open') return <Text tone="muted">This was answered already. Nothing more is needed here.</Text>
  if (NATIVE && held !== undefined) return <Answered id={task.id} answer={held} />
  const filled = url.trim().length >= 8
  const says = (o: string) => (o === LISTING_ANSWERS.done && h?.values.length ? 'I sent it' : o === HANDOVER_ANSWERS.nothing ? 'I did not find myself' : optionLabel(o, name))
  const ready = opened || !(task.link || task.messageId)
  const answerTo = (label: string, onPress: () => void, o?: string) =>
    ready && o !== HANDOVER_ANSWERS.skip ? <Button key={label} label={label} variant="secondary" loading={!!o && resolve.isPending && resolve.variables === o} disabled={busy} onPress={onPress} /> : <Link key={label} label={label} quiet onPress={() => (busy ? undefined : onPress())} style={{ marginRight: space.lg }} />
  return (
    <>
      {how ? <Text>{how}</Text> : <Linked text={task.body} variant="body" />}
      {task.link ? <Button label={task.link.label} variant={opened ? 'secondary' : 'primary'} onPress={() => void openLink(task.link!.url).then(() => setOpened(true))} style={{ alignSelf: 'flex-start' }} /> : task.messageId ? <Button label="Read the email" onPress={() => router.push(`/message/${task.messageId}`)} style={{ alignSelf: 'flex-start' }} /> : null}
      {h?.values.length ? (
        <View role="list" accessibilityLabel="What to type. Nothing more than this" style={{ gap: space.sm }}>
          {h.values.map((v) => (
            <View key={v.label} role="listitem" style={{ flexDirection: large ? 'column' : 'row', columnGap: space.lg }}>
              <Text tone="muted" style={large ? undefined : { width: wide ? 184 : 104 }}>
                {v.label}
              </Text>
              <Text selectable style={large ? undefined : { flex: 1 }}>
                {v.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {h?.paste && found ? (
        <View style={{ gap: space.md }}>
          <Field label="Paste the page address here" value={url} onChangeText={setUrl} help={`It starts with https://www.${h.paste.domain}/`} autoCapitalize="none" autoCorrect={false} inputMode="url" onSubmitEditing={() => (!filled || busy ? undefined : paste.mutate())} />
          <Button label="Check this page" loading={paste.isPending} disabled={!filled || busy} onPress={() => paste.mutate()} style={{ alignSelf: 'flex-start' }} />
          <Wrong error={paste.error} otherwise="Could not send the address. Try again." />
        </View>
      ) : null}
      <Actions>
        {h?.paste && !found ? answerTo('I found myself', () => setFound(true)) : null}
        {task.options.map((o) => answerTo(says(o), () => resolve.mutate(o), o))}
      </Actions>
      <Wrong error={resolve.error} otherwise="Could not send your answer. Try again." />
      <Fold label={how ? 'Why can’t you do this for me?' : 'What happens next'} quiet>
        <View style={{ gap: space.md }}>
          {how ? <Linked text={task.body} variant="body" tone="muted" /> : null}
          <Dashes items={task.options.flatMap((o) => (task.outcomes?.[o] ? [`${says(o)}: ${task.outcomes[o]}`] : []))} />
          {(h?.links ?? []).map((l) => (
            <Link key={l.url} role="link" label={l.label} onPress={() => void openLink(l.url)} />
          ))}
        </View>
      </Fold>
    </>
  )
}
