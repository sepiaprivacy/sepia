import { useState } from 'react'
import { View } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LISTING_ANSWERS, type TaskHandover } from '@sepia/contracts'
import { useStanding } from '../../src/billing/useStanding'
import { api, queryKeys, useMessage, useTask, type Task } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { Linked, LinkRow } from '../../src/components/Linked'
import { MessageBody } from '../../src/components/MessageBody'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Actions, ArrowLink, Button, ErrorState, Field, Loading, Notice, Row, Rows, Section } from '../../src/components/ui'
import { haptics } from '../../src/lib/haptics'
import { relative } from '../../src/lib/format'
import { NATIVE } from '../../src/lib/platform'
import { outbox, Undone, useOutbox } from '../../src/lib/undo'
import { optionLabel } from '../../src/lib/words'
import { useDependentName } from '../../src/profile/ProfileProvider'
import { space } from '../../src/theme/tokens'

/**
 * One "Needs you" card with everything needed to deal with it here: the message it is about (in full), the page to
 * open when there is one, each choice with what Sepia does after it, and what happened once it is answered.
 */
export default function TaskScreen() {
  const gate = useAuthGate()
  const { id } = useLocalSearchParams<{ id: string }>()
  const q = useTask(gate ? '' : (id ?? ''))
  if (gate) return gate
  return (
    <>
      <Stack.Screen options={{ title: 'Needs you' }} />
      {q.isPending ? (
        <Loading label="Loading" />
      ) : (
        <Screen width="reading" topInset={false} onRefresh={() => q.refetch()}>
          {q.error ? <ErrorState error={q.error} since={q.dataUpdatedAt} onRetry={() => void q.refetch()} /> : null}
          {q.data ? <Detail task={q.data} /> : null}
        </Screen>
      )}
    </>
  )
}

/** Where they came from when that is the dashboard: a replaced page would be a second copy of it on a phone. */
const goHome = () => (NATIVE ? router.dismissTo('/home') : router.replace('/home'))

function Detail({ task }: { task: Task }) {
  const qc = useQueryClient()
  const dependent = useDependentName()
  const message = useMessage(task.messageId ?? '')
  const [picked, setPicked] = useState<string | null>(null)
  const [done, setDone] = useState<{ answer: string | null; next: string | null } | null>(null)
  const resolve = useMutation({
    mutationFn: (answer: string | undefined) => outbox.hold(task.id, answer ?? '', () => api.resolveTask(task.id, answer)),
    onMutate: (answer) => setPicked(answer ?? ''),
    onSuccess: (_t, answer) => {
      haptics.success()
      setDone({ answer: answer ?? null, next: answer ? (task.outcomes?.[answer] ?? null) : null })
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      // The household's own lines count the same questions.
      void qc.invalidateQueries({ queryKey: queryKeys.household })
      void qc.invalidateQueries({ queryKey: queryKeys.progress })
      void qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      void qc.invalidateQueries({ queryKey: queryKeys.task(task.id) })
      if (task.ref) void qc.invalidateQueries({ queryKey: queryKeys.request(task.ref) })
    },
    onError: () => setPicked(null),
  })
  // The complaint card: the packet is a file to read and file with the regulator. Sepia never files it.
  const packet = useMutation({ mutationFn: () => api.complaintPacket(task.id) })
  const { noPlan } = useStanding()
  // On a phone the answer waits a few seconds, and can be taken back until then (lib/undo.ts).
  const [pasted, setPasted] = useState(false)
  const box = useOutbox()
  const held = NATIVE && !done ? box.answers.get(task.id) : undefined
  const open = task.status === 'open' && !done && !pasted && held === undefined
  const failed = resolve.error ? (resolve.error instanceof Undone ? null : resolve.error) : box.failed.has(task.id) && open ? new Error('Your answer was not sent. Try again.') : null
  const addDetail = task.kind === 'add_detail' ? (/date of birth/.test(task.title) ? 'birthDate' : 'birthYear') : null
  const options = task.options.length ? task.options : [undefined]
  // What a reply meant is for the person to say: with several readings on offer, none is put forward.
  const oneIsLikely = !addDetail && task.kind !== 'complaint' && options.length <= 2
  return (
    <>
      <View style={{ gap: space.md }}>
        <Text variant="title">{task.title}</Text>
        <Text variant="micro" tone="muted">
          Asked {relative(task.createdAt)}
        </Text>
        {/* A card about mail that failed the sender check quotes its sender and subject: links in it get the warning. */}
        <Linked text={task.body} variant="body" tone="muted" caution={task.kind === 'unclear_reply' && !task.ref} />
        {addDetail && open ? (
          <View style={{ gap: space.sm }}>
            <Button label="Add it" onPress={() => router.push({ pathname: '/people-search', params: { add: addDetail } })} style={{ alignSelf: 'flex-start' }} />
            <Text variant="caption" tone="muted">
              {noPlan ? 'You add it under Details. Your agent finishes the removal with it once you have a plan.' : 'You add it under Details, and your agent finishes the removal with it.'}
            </Text>
          </View>
        ) : null}
        {task.kind === 'complaint' && open ? <Button label="Open the packet" loading={packet.isPending} onPress={() => packet.mutate()} style={{ alignSelf: 'flex-start' }} /> : null}
        {packet.error ? <Notice tone="danger">{packet.error instanceof Error ? packet.error.message : 'Could not open the packet.'}</Notice> : null}
      </View>

      {task.messageId ? (
        <Section title="The message this is about" stacked>
          {message.isPending ? <Loading label="Loading the message" /> : message.data ? <MessageBody m={message.data} subject /> : <Text tone="muted">The message could not be loaded. Try again later.</Text>}
        </Section>
      ) : null}

      {task.link && !(task.handover && open) && !pasted && done?.answer !== LISTING_ANSWERS.no ? (
        <View style={{ marginVertical: -space.md }}>
          <LinkRow label={task.link.label} url={task.link.url} last />
        </View>
      ) : null}

      {task.handover && open ? <Handover taskId={task.id} h={{ ...task.handover, links: [...(task.link ? [task.link] : []), ...task.handover.links] }} onPasted={() => setPasted(true)} /> : null}

      {open ? (
        <Section title="Your answer" note="Under each choice: what Sepia does next." stacked>
          <Rows>
            {options.map((opt, i) => {
              const label = opt ? optionLabel(opt, dependent) : 'Got it'
              const next = opt ? task.outcomes?.[opt] : undefined
              return oneIsLikely ? (
                <View key={opt ?? 'ack'} style={{ gap: space.sm, paddingVertical: space.md }}>
                  <Button label={label} variant={i === 0 && !task.handover?.paste ? 'primary' : 'secondary'} loading={resolve.isPending && picked === (opt ?? '')} disabled={resolve.isPending} onPress={() => resolve.mutate(opt)} style={{ alignSelf: 'flex-start' }} />
                  {next ? (
                    <Text variant="caption" tone="muted">
                      {next}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <Row key={opt ?? 'ack'} role="button" label={label} detail={next} value={resolve.isPending && picked === (opt ?? '') ? 'Sending' : 'Answer'} onPress={() => (resolve.isPending ? undefined : resolve.mutate(opt))} last={i === options.length - 1} />
              )
            })}
          </Rows>
          {failed ? <Notice tone="danger">{failed instanceof Error ? failed.message : 'Could not send your answer. Try again.'}</Notice> : null}
        </Section>
      ) : held !== undefined ? (
        <Notice
          action={
            <Actions>
              {box.undoable.has(task.id) ? <Button label="Undo" size="sm" variant="secondary" hint="Your answer is sent in a few seconds" onPress={() => outbox.undo(task.id)} /> : null}
              <Button label="Back to the dashboard" size="sm" variant="secondary" onPress={goHome} />
            </Actions>
          }
        >
          {held ? `You answered: ${optionLabel(held, dependent)}. ${task.outcomes?.[held] ?? 'Your agent takes it from here.'}` : 'Done.'}
        </Notice>
      ) : (
        <Notice action={<Button label="Back to the dashboard" size="sm" variant="secondary" onPress={goHome} style={{ alignSelf: 'flex-start' }} />}>
          {pasted ? 'Thank you. Sepia checks that page. If it may be you, a card asks you before anything is sent.' : done?.answer ? `You answered: ${optionLabel(done.answer, dependent)}. ${done.next ?? 'Your agent takes it from here.'}` : 'This was answered already. Nothing more is needed here.'}
        </Notice>
      )}

      {task.ref ? <ArrowLink label="See the whole request" onPress={() => router.push(`/request/${task.ref}`)} /> : null}
      {/* "Not me" deletes what the listing showed: once answered, there is a listing to see only if the card still links to one. */}
      {task.kind === 'confirm_listing' && (open || (task.link && done?.answer !== LISTING_ANSWERS.no)) ? <ArrowLink label="See the listing and its screenshot" onPress={() => router.push('/people-search')} /> : null}
    </>
  )
}

/** What the person needs to take a step in their own browser: more pages, what to type, and a place for the address they find. */
function Handover({ taskId, h, onPasted }: { taskId: string; h: TaskHandover; onPasted: () => void }) {
  const dependent = useDependentName()
  const qc = useQueryClient()
  const [url, setUrl] = useState('')
  const paste = useMutation({
    mutationFn: () => api.pasteListing(taskId, url.trim()),
    onSuccess: () => {
      haptics.success()
      onPasted()
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      void qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
    },
  })
  return (
    <>
      {h.links.length ? (
        <View style={{ marginVertical: -space.md }}>
          {h.links.map((l, i) => (
            <LinkRow key={l.url} label={l.label} url={l.url} last={i === h.links.length - 1} />
          ))}
        </View>
      ) : null}
      {h.values.length ? (
        <Section title="What to type" note="Nothing more than this. Leave out anything else the form asks for." stacked>
          <View style={{ gap: space.md }}>
            {h.values.map((v) => (
              <View key={v.label}>
                <Text variant="micro" tone="muted">
                  {v.label}
                </Text>
                <Text variant="callout" selectable>
                  {v.value}
                </Text>
              </View>
            ))}
          </View>
        </Section>
      ) : null}
      {h.paste ? (
        <Section title={dependent ? `Found ${dependent}?` : 'Found yourself?'} note="Open the listing, copy its address from the top of your browser and paste it here." stacked>
          <View style={{ gap: space.md }}>
            <Field label={`Address of the listing on ${h.paste.site}`} value={url} onChangeText={setUrl} placeholder={`https://www.${h.paste.domain}/`} autoCapitalize="none" autoCorrect={false} inputMode="url" onSubmitEditing={() => (url.trim().length < 8 || paste.isPending ? undefined : paste.mutate())} />
            <Button label="Check this page" loading={paste.isPending} disabled={url.trim().length < 8} onPress={() => paste.mutate()} style={{ alignSelf: 'flex-start' }} />
            {paste.error ? <Notice tone="danger">{paste.error instanceof Error ? paste.error.message : 'Could not send the address. Try again.'}</Notice> : null}
          </View>
        </Section>
      ) : null}
    </>
  )
}
