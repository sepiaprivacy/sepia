import { Pressable, View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { NotificationsInput, UpdatePace } from '@sepia/contracts'
import { api, queryKeys, useMe, type Me } from '../api'
import { Text } from '../components/Text'
import { Button, Notice, Row, Toggle } from '../components/ui'
import { haptics } from '../lib/haptics'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { space } from '../theme/tokens'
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

function Mark({ on }: { on: boolean }) {
  const { c } = useTheme()
  return <View style={{ width: 20, height: 20, marginTop: 2, borderRadius: 10, borderWidth: 1.5, borderColor: on ? c.ink : c.lineStrong, alignItems: 'center', justifyContent: 'center' }}>{on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.ink }} /> : null}</View>
}

function Choice({ label, detail, on, again, onPress, last }: { label: string; detail: string; on: boolean; /** Choosing it once more does something too: it tries an address that did not take our mail. */ again?: boolean; onPress: () => void; last?: boolean }) {
  const { c } = useTheme()
  const { large } = useLayout()
  return (
    <Pressable
      role="radio"
      aria-checked={on}
      accessibilityState={{ checked: on }}
      accessibilityLabel={`${label}. ${detail}`}
      onPress={() => {
        if (on && !again) return
        haptics.select()
        onPress()
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ flexDirection: 'row', gap: large ? space.sm : space.md, paddingVertical: space.md, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line, opacity: pressed || (hovered && !on) ? 0.75 : 1 })}
    >
      <Mark on={on} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyStrong">{label}</Text>
        <Text variant="caption" tone="muted">
          {detail}
        </Text>
      </View>
    </Pressable>
  )
}

/** How often Sepia writes. `setup`: at the end of setup, where nothing can be switched off yet. */
export function PaceChoices({ setup }: { setup?: boolean }) {
  const { now, set } = useChoices()
  const off = now?.email === false
  const pace: UpdatePace = now?.pace ?? 'right'
  return (
    <View>
      <View role="radiogroup" accessibilityLabel="How often Sepia writes" style={{ marginTop: -space.md }}>
        {PACES.map((p, i) => (
          <Choice key={p.id} label={p.label} detail={p.detail} on={!off && pace === p.id} again={!!now?.trouble} onPress={() => set.mutate({ pace: p.id })} last={setup && i === PACES.length - 1} />
        ))}
        {setup ? null : <Choice label="No updates" detail="Every message is still written and kept on the Progress page." on={off} onPress={() => set.mutate({ email: false })} last />}
      </View>
      {set.error ? (
        <Text variant="caption" tone="danger" role="alert">
          {set.error instanceof Error ? set.error.message : 'That was not saved. Try again.'}
        </Text>
      ) : null}
      <Text variant="caption" tone="muted" style={{ paddingTop: space.md }}>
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
    <Row label="Email when something needs you" detail={ONLY_NEEDS} trailing={<Toggle value={on} onChange={(email) => set.mutate({ email })} label={on ? 'Turn off email when something needs you' : 'Turn on email when something needs you'} />} last>
      <Text variant="caption" tone="muted">
        {ALWAYS}
      </Text>
      {set.error ? (
        <Text variant="caption" tone="danger" role="alert">
          {set.error instanceof Error ? set.error.message : 'That was not saved. Try again.'}
        </Text>
      ) : null}
    </Row>
  )
}

/** Email that says nothing to whoever else sees it. What it cannot hide stands right under the switch. */
export function DiscreetChoice({ last }: { last?: boolean }) {
  const { now, set } = useChoices()
  const on = now?.discreet === true
  const updatesOn = useUpdatesOn()
  return (
    <Row label="Keep emails discreet" detail={DISCREET} trailing={<Toggle value={on} onChange={(v) => set.mutate({ discreet: v })} label={on ? 'Turn off discreet emails' : 'Turn on discreet emails'} />} last={last}>
      <Text variant="caption" tone="muted">
        {updatesOn ? NOT_HIDDEN : NOT_HIDDEN_ONLY_NEEDS}
      </Text>
      {set.error ? (
        <Text variant="caption" tone="danger" role="alert">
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
  return <Notice tone="warn">{trouble.why === 'bounced' ? 'Our email to your sign-in address came back, so updates are not emailed. Everything is on the Progress page. Choose again below to try once more.' : 'One of our emails was marked as spam, so we stopped the updates. Choose below to get them again.'}</Notice>
}
