import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Ask, AsksView } from '@sepia/contracts'
import { api, ApiError, queryKeys, useRefresh, useTask } from '../api'
import { useWebAnswer } from '../case/web'
import { HandOver } from '../case/HandOver'
import { Text } from '../components/Text'
import { Actions, Button, Link } from '../components/ui'
import type { After } from './After'
import { Answered, Wrong } from '../frame/Answered'
import { lookAt, saveYes } from '../lib/asks'
import { handOver } from '../lib/case'
import { haptics } from '../lib/haptics'
import { NATIVE } from '../lib/platform'
import { outbox, useOutbox } from '../lib/undo'
import { optionLabel } from '../lib/words'
import { Detail, Namesake } from '../profile/Detail'
import { useDependentName } from '../profile/ProfileProvider'
import { isDetail } from '../profile/save'
import { useChoices } from '../updates/Choices'
import { Radio } from './Radio'

type Answer = 'yes' | 'no' | 'unsure'

/**
 * One thing that would help: what it is, why, and the answer, done right here. On Home a question about pages leads to the pages first,
 * because a yes is only taken for pages that were on screen (`pages`: they are).
 */
export function Question({ ask, pages: seen = false, bare = false, onLook, onDone }: { ask: Ask; /** Its pages are on screen: beside it, or right over it. */ pages?: boolean; /** The page's own sentence says what it is and why. */ bare?: boolean; /** Opens its pages where it stands. Otherwise they have a page of their own. */ onLook?: () => void; /** What follows from the answer. */ onDone?: (next: After) => void }) {
  const qc = useQueryClient()
  const [away, setAway] = useState(false)
  const put = useMutation({
    mutationFn: () => api.putAwayAsk({ key: ask.key, for: 'month' }),
    onSuccess: (next) => {
      haptics.success()
      qc.setQueryData<AsksView>(queryKeys.asks, next)
      onDone?.({ said: ask.pages.length ? 'Put away for a month. The pages stay in your search report.' : 'Put away for a month.', put: ask.key, ever: ask.putAway.includes('ever') })
    },
    onMutate: () => setAway(true),
    onError: () => setAway(false),
  })
  const notNow = ask.putAway.includes('month') ? () => put.mutate() : undefined
  const done = (next: string) => onDone?.(next)
  return (
    <View style={{ gap: 14, opacity: away ? 0.5 : 1 }}>
      {bare ? null : (
        <View style={{ gap: 4 }}>
          <Text variant="heading" aria-level={2}>
            {ask.title}
          </Text>
          <Text tone="muted">{ask.why}</Text>
        </View>
      )}
      <Does ask={ask} seen={seen} notNow={notNow} onLook={onLook} onDone={done} />
      <Wrong error={put.error} />
    </View>
  )
}

function Does({ ask, seen, notNow, onLook, onDone }: { ask: Ask; seen: boolean; notNow?: () => void; onLook?: () => void; onDone: (next: string) => void }) {
  const dependent = useDependentName()
  const { do: d } = ask
  const later = notNow ? <Link role="button" label="Not now" says={`Not now: ${ask.title}`} onPress={notNow} /> : null
  const effect = (
    <Text variant="small" tone="muted">
      {ask.effect}
    </Text>
  )
  if (d.type === 'open')
    return (
      <Actions>
        <Button label={d.label} onPress={() => router.push(d.path as never)} />
        {later}
      </Actions>
    )
  if (d.type === 'pages' || d.type === 'approve') {
    if (!seen)
      return (
        <Actions>
          <Button label={lookAt(ask.pages.length)} onPress={onLook ?? (() => router.push({ pathname: '/help-us', params: { ask: ask.key } }))} />
          {later}
        </Actions>
      )
    return d.type === 'pages' ? <ThatIsMe ask={ask} name={dependent} later={later} onDone={onDone} /> : null
  }
  if (d.type === 'field') {
    if (d.field === 'sameNameRelative') return <Namesake onDone={() => onDone('Saved.')} onCancel={notNow} />
    // A state decides the law: it is changed where all of the place stands.
    if (!isDetail(d.field))
      return (
        <>
          <Actions>
            <Button label="Add it" onPress={() => router.push({ pathname: '/information', params: { add: d.field } })} />
            {later}
          </Actions>
          {effect}
        </>
      )
    return (
      <>
        {effect}
        <Detail field={d.field} label={d.label} button={ask.kind === 'site_needs' && ask.pages[0] ? `Send it to ${ask.pages[0].site}` : 'Save'} onDone={() => onDone('Saved.')} onCancel={notNow} />
      </>
    )
  }
  if (d.type === 'task') return <Card ask={ask} task={d} later={later} name={dependent} onDone={onDone} />
  if (d.type === 'email') return <TryAgain effect={effect} />
  if (d.type === 'resend') return <SendAgain address={d.address} later={later} onDone={onDone} />
  return <Engines effect={effect} later={later} onDone={onDone} />
}

/** "That is me", "Not me", "I am not sure", for exactly the pages that lie beside it. What follows is said before it is saved. */
function ThatIsMe({ ask, name, later, onDone }: { ask: Ask; name: string | null; later: ReactNode; onDone: (next: string) => void }) {
  const qc = useQueryClient()
  const refresh = useRefresh()
  const [picked, setPicked] = useState<Answer | null>(null)
  const n = ask.pages.length
  const save = useMutation({
    mutationFn: (answer: Answer) => outbox.hold(ask.key, answer, () => api.answerAsk({ key: ask.key, answer, pages: ask.pages.map((p) => p.listingId) })),
    onSuccess: (next, answer) => {
      haptics.success()
      onDone(answer === 'yes' ? (n === 1 ? 'We ask the site to take it down.' : 'We ask the sites to take them down.') : answer === 'no' ? 'We leave these pages alone.' : 'We ask again in a month. Nothing is taken down meanwhile.')
      qc.setQueryData<AsksView>(queryKeys.asks, next)
      void refresh()
    },
    // The question holds other pages by now: they are shown before anything is answered for them.
    onError: (e) => e instanceof ApiError && e.code === 'ask_changed' && void refresh(),
  })
  const held = useOutbox().answers.get(ask.key)
  if (NATIVE && held !== undefined) return <Answered id={ask.key} answer={held} words={held === 'yes' ? 'Saved as yours.' : held === 'no' ? 'Saved as somebody else.' : 'We ask again later.'} />
  const follows = picked === 'yes' ? ask.effect : picked === 'no' ? (ask.effectNo ?? '') : picked === 'unsure' ? 'We ask again in a month. Nothing is taken down, and nothing is erased.' : ''
  return (
    <View style={{ gap: 14 }}>
      <Radio
        label={ask.title}
        value={picked}
        onChange={setPicked}
        options={[
          { id: 'yes', label: `That is ${name ?? 'me'}` },
          { id: 'no', label: `Not ${name ?? 'me'}` },
          { id: 'unsure', label: 'I am not sure' },
        ]}
      />
      {picked ? (
        <>
          <Text accessibilityLiveRegion="polite" aria-live="polite" tone="muted">
            {follows}
          </Text>
          <Button label={picked === 'yes' ? saveYes(n) : 'Save'} loading={save.isPending} onPress={() => save.mutate(picked)} style={{ alignSelf: 'flex-start' }} />
        </>
      ) : (
        later
      )}
      <Wrong error={save.error} />
    </View>
  )
}

/** A card with its own answers. One about a message, or with many answers, has a page. A step for their own browser is done here. */
function Card({ ask, task, later, name, onDone }: { ask: Ask; task: Extract<Ask['do'], { type: 'task' }>; later: ReactNode; name: string | null; onDone: (next: string) => void }) {
  const refresh = useRefresh()
  const [doing, setDoing] = useState(false)
  const full = useTask(doing ? task.taskId : '')
  const resolve = useMutation({
    mutationFn: (answer: string | undefined) => outbox.hold(task.taskId, answer ?? '', () => api.resolveTask(task.taskId, answer)),
    onSuccess: async (_r, answer) => {
      haptics.success()
      onDone((answer && task.outcomes[answer]) || 'Done.')
      await refresh()
    },
  })
  const held = useOutbox().answers.get(task.taskId)
  if (NATIVE && held !== undefined) return <Answered id={task.taskId} answer={held} />
  if (task.handover) {
    if (doing && full.data) return <HandOver task={full.data} how={handOver({ kind: task.handover.paste ? 'search' : 'form' }, task.handover.paste?.site ?? 'the site')} onDone={(r) => onDone(r.next)} />
    return (
      <>
        <Actions>
          <Button label="Do it now" loading={doing && full.isPending} onPress={() => setDoing(true)} />
          {later}
        </Actions>
        <Wrong error={full.error} />
      </>
    )
  }
  if (task.messageId || task.options.length > 2 || ask.kind === 'complaint')
    return (
      <Actions>
        <Button label={task.messageId ? 'Read it and answer' : ask.kind === 'complaint' ? 'Open it' : 'See the choices'} onPress={() => router.push(`/task/${task.taskId}`)} />
        {later}
      </Actions>
    )
  const options = task.options.length ? task.options : [undefined]
  return (
    <>
      <Actions>
        {options.map((o, i) => (
          <Button key={o ?? 'ok'} variant={i ? 'secondary' : 'primary'} label={o ? optionLabel(o, name) : 'Got it'} loading={resolve.isPending && resolve.variables === o} disabled={resolve.isPending} onPress={() => resolve.mutate(o)} />
        ))}
        {later}
      </Actions>
      <Wrong error={resolve.error} otherwise="Could not send your answer. Try again." />
    </>
  )
}

/** Our email came back. Saving any choice tries the address once more. */
function TryAgain({ effect }: { effect: ReactNode }) {
  const { set } = useChoices()
  const refresh = useRefresh()
  return (
    <>
      {effect}
      <Actions>
        <Button label="Try this address again" loading={set.isPending} onPress={() => set.mutate({ email: true }, { onSuccess: () => void refresh() })} />
      </Actions>
      <Wrong error={set.error} />
    </>
  )
}

function SendAgain({ address, later, onDone }: { address: string; later: ReactNode; onDone: (next: string) => void }) {
  const refresh = useRefresh()
  const send = useMutation({
    mutationFn: () => api.resendEmail(address),
    onSuccess: () => {
      haptics.success()
      void refresh()
      onDone('A new link is on its way. Look into that inbox.')
    },
  })
  return (
    <>
      <Actions>
        <Button label="Send the link again" loading={send.isPending} onPress={() => send.mutate()} />
        {later}
      </Actions>
      <Wrong error={send.error} />
    </>
  )
}

function Engines({ effect, later, onDone }: { effect: ReactNode; later: ReactNode; onDone: (next: string) => void }) {
  const save = useWebAnswer((yes) => onDone(yes ? 'We search there a few times and show you what we find.' : 'We do not search there. Everything else goes on.'))
  return (
    <>
      {effect}
      <Actions>
        <Button label="Yes, search there" loading={save.isPending && save.variables} disabled={save.isPending} onPress={() => save.mutate(true)} />
        <Button label="No" variant="secondary" loading={save.isPending && !save.variables} disabled={save.isPending} onPress={() => save.mutate(false)} />
        {later}
      </Actions>
      <Text variant="small" tone="muted">
        No answer counts as no. You can change it in Settings.
      </Text>
      <Wrong error={save.error} otherwise="Could not save your answer." />
    </>
  )
}
