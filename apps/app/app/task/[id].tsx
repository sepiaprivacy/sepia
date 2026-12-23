import { useState } from 'react'
import { View } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LISTING_ANSWERS } from '@sepia/contracts'
import { api, queryKeys, useMessage, useTask, type Task } from '../../src/api'
import { useAuthGate } from '../../src/auth/guard'
import { Linked, LinkRow } from '../../src/components/Linked'
import { MessageBody } from '../../src/components/MessageBody'
import { Screen } from '../../src/components/Screen'
import { Text } from '../../src/components/Text'
import { Button, Card, ErrorState, Loading, Notice, SectionTitle } from '../../src/components/ui'
import { haptics } from '../../src/lib/haptics'
import { relative } from '../../src/lib/format'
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
        <Screen width="column" topInset={false} onRefresh={() => q.refetch()}>
          {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
          {q.data ? <Detail task={q.data} /> : null}
        </Screen>
      )}
    </>
  )
}

function Detail({ task }: { task: Task }) {
  const qc = useQueryClient()
  const dependent = useDependentName()
  const message = useMessage(task.messageId ?? '')
  const [picked, setPicked] = useState<string | null>(null)
  const [done, setDone] = useState<{ answer: string | null; next: string | null } | null>(null)
  const resolve = useMutation({
    mutationFn: (answer: string | undefined) => api.resolveTask(task.id, answer),
    onMutate: (answer) => setPicked(answer ?? ''),
    onSuccess: (_t, answer) => {
      haptics.success()
      setDone({ answer: answer ?? null, next: answer ? (task.outcomes?.[answer] ?? null) : null })
      void qc.invalidateQueries({ queryKey: queryKeys.dashboard })
      void qc.invalidateQueries({ queryKey: queryKeys.peopleSearch })
      void qc.invalidateQueries({ queryKey: queryKeys.task(task.id) })
      if (task.ref) void qc.invalidateQueries({ queryKey: queryKeys.request(task.ref) })
    },
    onError: () => setPicked(null),
  })
  const open = task.status === 'open' && !done
  const addDetail = task.kind === 'add_detail' ? (/date of birth/.test(task.title) ? 'birthDate' : 'birthYear') : null
  const options = task.options.length ? task.options : [undefined]
  return (
    <>
      <View style={{ gap: space.sm }}>
        <Text variant="title" role="heading">
          {task.title}
        </Text>
        <Text variant="caption" tone="faint">
          Asked {relative(task.createdAt)}
        </Text>
        {/* A card about mail that failed the sender check quotes its sender and subject: links in it get the warning. */}
        <Linked text={task.body} variant="body" caution={task.kind === 'unclear_reply' && !task.ref} />
      </View>

      {task.messageId ? (
        <View>
          <SectionTitle title="The message this is about" />
          <Card>
            {message.isPending ? <Loading label="Loading the message" /> : message.data ? <MessageBody m={message.data} /> : <Text tone="muted">The message could not be loaded. Try again later.</Text>}
          </Card>
        </View>
      ) : null}

      {task.link && done?.answer !== LISTING_ANSWERS.no ? <LinkRow label={task.link.label} url={task.link.url} /> : null}
      {task.ref ? <Button label="See the whole request" variant="ghost" size="sm" icon="arrow-forward" onPress={() => router.push(`/request/${task.ref}`)} style={{ alignSelf: 'flex-start' }} /> : null}
      {/* "Not me" deletes what the listing showed: once answered, there is a listing to see only if the card still links to one. */}
      {task.kind === 'confirm_listing' && (open || (task.link && done?.answer !== LISTING_ANSWERS.no)) ? <Button label="See the listing and its screenshot" variant="ghost" size="sm" icon="arrow-forward" onPress={() => router.push('/people-search')} style={{ alignSelf: 'flex-start' }} /> : null}

      {open ? (
        <View>
          <SectionTitle title="Your answer" note="Under each choice: what Sepia does next." />
          <View style={{ gap: space.sm }}>
            {addDetail ? (
              <Card style={{ gap: space.sm }}>
                <Button label="Add it" icon="add" onPress={() => router.push({ pathname: '/people-search', params: { add: addDetail } })} style={{ alignSelf: 'flex-start' }} />
                <Text variant="caption" tone="muted">
                  You add it under Details, and your agent finishes the removal with it.
                </Text>
              </Card>
            ) : null}
            {/* What a reply meant is for the person to say: with several readings on offer, none is put forward. */}
            {options.map((opt, i) => (
              <Card key={opt ?? 'ack'} style={{ gap: space.sm }}>
                <Button label={opt ? optionLabel(opt, dependent) : 'Got it'} variant={i === 0 && !addDetail && options.length <= 2 ? 'primary' : 'secondary'} loading={resolve.isPending && picked === (opt ?? '')} disabled={resolve.isPending} onPress={() => resolve.mutate(opt)} style={{ alignSelf: 'flex-start' }} />
                {opt && task.outcomes?.[opt] ? (
                  <Text variant="caption" tone="muted">
                    {task.outcomes[opt]}
                  </Text>
                ) : null}
              </Card>
            ))}
          </View>
          {resolve.error ? (
            <Notice tone="danger" icon="alert-circle-outline">
              {resolve.error instanceof Error ? resolve.error.message : 'Could not send your answer. Try again.'}
            </Notice>
          ) : null}
        </View>
      ) : (
        <Notice icon="checkmark-circle-outline" action={<Button label="Back to the dashboard" size="sm" variant="secondary" onPress={() => router.replace('/home')} style={{ alignSelf: 'flex-start' }} />}>
          {done?.answer ? `You answered: ${optionLabel(done.answer, dependent)}. ${done.next ?? 'Your agent takes it from here.'}` : 'This was answered already. Nothing more is needed here.'}
        </Notice>
      )}
    </>
  )
}
