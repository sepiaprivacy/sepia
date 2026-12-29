import { useState } from 'react'
import { View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { NotificationsInput, UpdatePace } from '@sepia/contracts'
import { api, queryKeys, useMe, type Me } from '../api'
import { Text } from '../components/Text'
import { Radio } from '../asks/Radio'
import { Button, Link, Notice, Row, Toggle } from '../components/ui'
import { haptics } from '../lib/haptics'
import { ALWAYS, DISCREET, NOT_HIDDEN, NOT_HIDDEN_ONLY_NEEDS, ONLY_NEEDS, PACES } from './words'

/** The login's own choices, and a way to change them that shows at once and goes back when it was not saved. */
export function useChoices() {
  const qc = useQueryClient()
  const now = useMe().data?.notifications
  const set = useMutation({
    mutationFn: (input: NotificationsInput) => api.setNotifications(input),
    onMutate: (input) => {
      const before = qc.getQueryData<Me>(queryKeys.me)
      if (before?.notifications) {
        const n = before.notifications
        qc.setQueryData<Me>(queryKeys.me, { ...before, notifications: { ...n, ...(input.pace ? { email: true, pace: input.pace } : {}), ...(input.email !== undefined ? { email: input.email } : {}), ...(input.discreet !== undefined ? { discreet: input.discreet } : {}), ...(input.push && n.push ? { push: { ...n.push, ...input.push } } : {}) } })
      }
      return before
    },
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.me, next)
      haptics.success()
    },
    onError: (_e, _input, before) => before && qc.setQueryData(queryKeys.me, before),
  })
  return { now, set }
}

/** How often Sepia writes. `setup`: at the end of setup, where nothing can be switched off yet. */
export function PaceChoices({ setup }: { setup?: boolean }) {
  const { now, set } = useChoices()
  const off = now?.email === false
  const pace: UpdatePace = now?.pace ?? 'right'
  return (
    <View style={{ gap: 12 }}>
      <Radio
        label="How often Sepia writes"
        value={off ? 'none' : pace}
        // Choosing it once more does something too: it tries an address that did not take our mail.
        again={!!now?.trouble}
        onChange={(v) => set.mutate(v === 'none' ? { email: false } : { pace: v })}
        options={[...PACES, ...(setup ? [] : [{ id: 'none' as const, label: 'No updates', detail: 'Every message is still written and kept for you to read here.' }])]}
      />
      {set.error ? (
        <Text variant="small" tone="danger" role="alert">
          {set.error instanceof Error ? set.error.message : 'That was not saved. Try again.'}
        </Text>
      ) : null}
      <Text variant="small" tone="muted">
        {ALWAYS}
      </Text>
    </View>
  )
}

/** Are updates about the work switched on for this login? An older API does not say, and there they are. */
export const useUpdatesOn = (): boolean => useMe().data?.notifications?.updates !== false

/** In place of the pace while updates are not switched on: the one kind of email there is, and a way to stop it. */
export function NeedsOnly() {
  const { now, set } = useChoices()
  const on = now?.email !== false
  return (
    <Row label="Email when something needs you" detail={ONLY_NEEDS} trailing={<Toggle value={on} onChange={(email) => set.mutate({ email })} label={on ? 'Turn off email when something needs you' : 'Turn on email when something needs you'} />}>
      <Text variant="small" tone="muted">
        {ALWAYS}
      </Text>
      {set.error ? (
        <Text variant="small" tone="danger" role="alert">
          {set.error instanceof Error ? set.error.message : 'That was not saved. Try again.'}
        </Text>
      ) : null}
    </Row>
  )
}

/** Email that says nothing to whoever else sees it. What it does and what it cannot hide is one press away, before it is switched on. */
export function DiscreetChoice() {
  const { now, set } = useChoices()
  const [open, setOpen] = useState(false)
  const on = now?.discreet === true
  const updatesOn = useUpdatesOn()
  return (
    <Row label="Discreet email" detail={`${on ? 'On' : 'Off'}. For anybody who shares a phone, a screen or an inbox: an email then says only that there is something to read.`} trailing={<Toggle value={on} onChange={(v) => set.mutate({ discreet: v })} label={on ? 'Turn off discreet email' : 'Turn on discreet email'} />}>
      <Link role="button" quiet label="What it hides, and what it cannot" expanded={open} onPress={() => setOpen(!open)} style={{ marginTop: -10 }} />
      {open ? (
        <Text variant="small" tone="muted">
          {`${DISCREET} ${updatesOn ? NOT_HIDDEN : NOT_HIDDEN_ONLY_NEEDS}`}
        </Text>
      ) : null}
      {set.error ? (
        <Text variant="small" tone="danger" role="alert">
          {set.error instanceof Error ? set.error.message : 'That was not saved. Try again.'}
        </Text>
      ) : null}
    </Row>
  )
}

/** Our email does not reach the sign-in address: say so where the choice is, since nothing chosen here can work then. */
export function MailTrouble() {
  const { now, set } = useChoices()
  const trouble = now?.trouble
  const updates = useUpdatesOn()
  if (!trouble) return null
  // Without a pace to choose again, trying once more is a button of its own.
  if (!updates)
    return (
      <Notice tone="warn" action={<Button label="Try my address again" size="sm" variant="secondary" loading={set.isPending} onPress={() => set.mutate({ email: true })} style={{ alignSelf: 'flex-start' }} />}>
        {trouble.why === 'bounced' ? 'Our email to your sign-in address came back, so nothing is emailed. What needs you is on Home.' : 'One of our emails was marked as spam, so we stopped writing. What needs you is on Home.'}
      </Notice>
    )
  return <Notice tone="warn">{trouble.why === 'bounced' ? 'Our email to your sign-in address came back, so updates are not emailed. Everything is under What’s new. Choose again below to try once more.' : 'One of our emails was marked as spam, so we stopped the updates. Choose below to get them again.'}</Notice>
}
