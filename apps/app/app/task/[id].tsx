import { useState } from 'react'
import { View } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMutation } from '@tanstack/react-query'
import { LISTING_ANSWERS } from '@sepia/contracts'
import type { ReplyKind } from '@sepia/core'
import { api, useMessage, useRefresh, useTask, type Task } from '../../src/api'
import { Radio } from '../../src/asks/Radio'
import { useAuthGate } from '../../src/auth/guard'
import { useStanding } from '../../src/billing/useStanding'
import { HandOver } from '../../src/case/HandOver'
import { Linked, LinkRow } from '../../src/components/Linked'
import { MessageBody } from '../../src/components/MessageBody'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Actions, Button, ErrorState, Link } from '../../src/components/ui'
import { Answered, Wrong } from '../../src/frame/Answered'
import { Cap } from '../../src/frame/sheets'
import { handOver } from '../../src/lib/case'
import { haptics } from '../../src/lib/haptics'
import { NATIVE } from '../../src/lib/platform'
import { onDay } from '../../src/lib/say'
import { outbox, Undone, useOutbox } from '../../src/lib/undo'
import { optionLabel } from '../../src/lib/words'
import { OnInk } from '../../src/frame/OnInk'
import { useLayout } from '../../src/theme/ThemeProvider'
import { useDependentName } from '../../src/profile/ProfileProvider'

/**
 * One question with everything needed to answer it here: the message it is about lies on the ink, and under each answer stands what
 * follows from it before anything is sent.
 */
export default function TaskScreen() {
  const gate = useAuthGate()
  const { id } = useLocalSearchParams<{ id: string }>()
  const q = useTask(gate ? '' : (id ?? ''))
  const { wide } = useLayout()
  const message = useMessage(gate ? '' : (q.data?.messageId ?? ''))
  if (gate) return gate
  const t = q.data
  const mail = t?.messageId ? (
    <>
      <Cap title="The message this is about" />
      {message.data ? <MessageBody m={message.data} brief /> : <Text tone="muted">{message.error ? 'It could not be loaded. Try again later.' : 'One moment.'}</Text>}
    </>
  ) : null
  return (
    <>
      <Stack.Screen options={{ title: 'The question' }} />
      <Screen
        deep
        title={t ? t.title : q.error ? undefined : 'One moment.'}
        lead={
          t && !t.handover ? (
            <View style={{ gap: 6 }}>
              {/* A card about mail that failed the sender check quotes its sender and subject: links in it get the warning. */}
              <Linked text={t.body} variant="body" tone="muted" caution={t.kind === 'unclear_reply' && !t.ref} />
              <Text variant="small" tone="muted">
                Asked {onDay(t.createdAt)}.
              </Text>
            </View>
          ) : undefined
        }
        ink={wide ? mail : undefined}
        inkLabel="The message this is about"
        onRefresh={() => q.refetch()}
      >
        {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt || undefined} onRetry={() => void q.refetch()} /> : null}
        {/* It is read before it is answered: on a phone it stands over the answers. */}
        {mail && !wide ? <OnInk>{mail}</OnInk> : null}
        {t ? <Answer task={t} read={message.data?.classifiedAs ?? null} /> : null}
      </Screen>
    </>
  )
}

/** Our best reading of an answer, and which of the choices it is. Offered first only where there is one: it is never made up. */
const READS: Partial<Record<ReplyKind, { reads: string; answer: string }>> = {
  deleted: { reads: 'it says that it deleted the data', answer: 'They deleted my data' },
  no_record: { reads: 'it says that it has nothing', answer: 'They hold nothing on me' },
  refused: { reads: 'it refuses', answer: 'They refused' },
  wants_more_info: { reads: 'it wants more details', answer: 'They want more information' },
  wants_id: { reads: 'it wants an ID', answer: 'They want an ID document' },
  wants_form: { reads: 'it wants its own web form used', answer: 'They want their web form used' },
  acknowledged: { reads: 'it only says that it got the request', answer: 'Keep asking them' },
}

/** Where they came from when that is Home: a replaced page would be a second copy of it on a phone. */
const goHome = () => (NATIVE ? router.dismissTo('/home') : router.replace('/home'))

function Answer({ task, read }: { task: Task; /** What we took the message for, if anything. */ read: ReplyKind | null }) {
  const refresh = useRefresh()
  const dependent = useDependentName()
  const [picked, setPicked] = useState<string | null>(null)
  const [no, setNo] = useState(false)
  const many = task.options.length > 3
  const guess = task.kind === 'unclear_reply' && read && READS[read] && task.options.includes(READS[read].answer) ? READS[read] : null
  const [done, setDone] = useState<{ answer: string | null; next: string | null } | null>(null)
  const resolve = useMutation({
    mutationFn: (answer: string | undefined) => outbox.hold(task.id, answer ?? '', () => api.resolveTask(task.id, answer)),
    onSuccess: (_t, answer) => {
      haptics.success()
      setDone({ answer: answer ?? null, next: answer ? (task.outcomes?.[answer] ?? null) : null })
      void refresh()
    },
  })
  // The file for a complaint is for them to read and to send. We never file it.
  const packet = useMutation({ mutationFn: () => api.complaintPacket(task.id) })
  const { noPlan } = useStanding()
  // On a phone the answer waits a few seconds, and can be taken back until then (lib/undo.ts).
  const box = useOutbox()
  const held = NATIVE && !done ? box.answers.get(task.id) : undefined
  const open = task.status === 'open' && !done && held === undefined
  const failed = resolve.error && !(resolve.error instanceof Undone) ? resolve.error : box.failed.has(task.id) && open ? new Error('Your answer was not sent. Try again.') : null
  const addDetail = task.kind === 'add_detail' ? (/date of birth/.test(task.title) ? 'birthDate' : 'birthYear') : null
  const home = <Button label="Back to Home" variant="secondary" onPress={goHome} style={{ alignSelf: 'flex-start' }} />
  const more = (
    <>
      {task.ref ? <Link label="The whole request" onPress={() => router.push(`/request/${task.ref}`)} style={{ marginTop: -10 }} /> : null}
      {/* "Not me" erases what the page showed: once answered, there is a page to see only if the card still links to one. */}
      {task.kind === 'confirm_listing' && (open || (task.link && done?.answer !== LISTING_ANSWERS.no)) ? <Link label="See the page and its picture" onPress={() => router.push(open ? '/help-us' : { pathname: '/search/[id]', params: { id: 'newest' } })} style={{ marginTop: -10 }} /> : null}
    </>
  )
  if (task.handover && task.status === 'open' && !done)
    return (
      <View style={{ gap: 18 }}>
        <HandOver task={task} how={handOver(task.handover.paste ? { kind: 'search' } : { kind: 'form' }, task.handover.paste?.site ?? '')} onDone={setDone} />
      </View>
    )
  if (held !== undefined) return <Answered id={task.id} answer={held} words={held ? `You answered: ${optionLabel(held, dependent)}. ${task.outcomes?.[held] ?? 'We take it from here.'}` : 'Done.'} />
  if (!open)
    return (
      <View style={{ gap: 18 }}>
        <Text accessibilityLiveRegion="polite" aria-live="polite">
          {done && !done.answer && done.next ? done.next : done?.answer ? `You answered: ${optionLabel(done.answer, dependent)}. ${done.next ?? 'We take it from here.'}` : 'This was answered already. Nothing more is needed here.'}
        </Text>
        {home}
        {more}
      </View>
    )
  return (
    <View style={{ gap: 18 }}>
      {addDetail ? (
        <View style={{ gap: 10 }}>
          <Button label="Add it" onPress={() => router.push({ pathname: '/information', params: { add: addDetail } })} style={{ alignSelf: 'flex-start' }} />
          <Text variant="small" tone="muted">
            {noPlan ? 'The removal goes on with it once you have a plan.' : 'The removal goes on with it.'}
          </Text>
        </View>
      ) : null}
      {task.kind === 'complaint' ? <Button label="Open the file" variant="secondary" loading={packet.isPending} onPress={() => packet.mutate()} style={{ alignSelf: 'flex-start' }} /> : null}
      <Wrong error={packet.error} otherwise="Could not open the file." />
      {task.link ? <LinkRow label={task.link.label} url={task.link.url} /> : null}
      {task.options.length ? (
        guess && !no ? (
          <View style={{ gap: 14 }}>
            <Text variant="heading" aria-level={2}>{`We think ${guess.reads}. Is that right?`}</Text>
            <Text tone="muted">{task.outcomes?.[guess.answer]}</Text>
            <Actions>
              <Button label="Yes" loading={resolve.isPending} onPress={() => resolve.mutate(guess.answer)} />
              <Button label="No" variant="secondary" disabled={resolve.isPending} onPress={() => setNo(true)} />
            </Actions>
          </View>
        ) : (
        <>
          {/* What follows stands under the answer that is picked, and not seven times. */}
          <Radio label={task.title} value={picked} onChange={setPicked} options={task.options.map((o) => ({ id: o, label: optionLabel(o, dependent), detail: many && o !== picked ? undefined : task.outcomes?.[o] }))} />
          <Button label="Send my answer" disabled={!picked} loading={resolve.isPending} onPress={() => picked && resolve.mutate(picked)} style={{ alignSelf: 'flex-start' }} />
        </>
        )
      ) : (
        <Button label="Got it" loading={resolve.isPending} onPress={() => resolve.mutate(undefined)} style={{ alignSelf: 'flex-start' }} />
      )}
      <Wrong error={failed} otherwise="Could not send your answer. Try again." />
      {more}
    </View>
  )
}
