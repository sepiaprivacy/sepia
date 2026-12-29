import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { InfoItem, InformationView } from '@sepia/contracts'
import { api, queryKeys, useMe, useRefresh, useTrail } from '../api'
import { Text } from '../components/Text'
import { Actions, Button, Link } from '../components/ui'
import { Wrong } from '../frame/Answered'
import { useLaid } from '../frame/laid'
import { Cap, LetterSheet, TextSheet } from '../frame/sheets'
import { Opens, ToProof, UnderRow } from '../frame/Statement'
import { needsAuthorization } from '../lib/config'
import { haptics } from '../lib/haptics'
import { listed, onDay } from '../lib/say'
import { useLayout, useTheme } from '../theme/ThemeProvider'
import { Detail, Namesake } from './Detail'
import { Name, Place } from './NameAndPlace'
import { isDetail } from './save'

export type Doing = 'change' | 'add' | 'remove' | null

/** What came of a change, said where the thing stands. */
type OnSaid = (words: string | null) => void

/** What stands under a value without opening it: only what somebody would want to know unasked. */
const matters = (i: InfoItem): string | null => {
  if (i.helps) return `This would help. ${i.helps}`
  if (!i.email) return null
  if (i.email.confirmedAt == null) return 'Not confirmed, so it is in no letter.'
  return i.email.signIn ? 'You sign in with this one.' : null
}

/**
 * One thing we know, or do not: its value, or an empty line to fill in. Everything else about it, and what can be done with it, lies on the
 * ink when it is opened, so that the page can be taken in at a glance.
 */
export function Entry({ item: i, name, start = false, onSaid }: { item: InfoItem; /** A dependent's first name. */ name: string | null; /** Its empty line is open. */ start?: boolean; onSaid: OnSaid }) {
  const laid = useLaid()
  const { wide } = useLayout()
  const on = laid.open === i.id
  const second = matters(i)
  const under = second ? (
    <Text variant="small" tone={i.helps ? 'ink' : 'muted'}>
      {second}
    </Text>
  ) : null
  if (i.value === null) return <Missing item={i} name={name} start={start} onSaid={onSaid} under={under} />
  return (
    <View>
      <Pressable role="button" aria-expanded={on} accessibilityLabel={`${i.label}: ${i.value}.${second ? ` ${second}` : ''}`} accessibilityHint="Opens who has had it, and what can be done with it" onPress={() => laid.lay(on && laid.toInk === null ? null : i.id)}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: 16, paddingVertical: wide ? 10 : 9 }}>
            <View style={{ flex: 1 }}>
              <Text variant="small" tone="muted">
                {i.label}
              </Text>
              <Text variant="item" style={{ fontWeight: '500', textDecorationLine: pressed || hovered || on ? 'underline' : 'none' }}>
                {i.value}
              </Text>
              {under}
            </View>
            <Opens center down={on && laid.toInk === null} />
          </View>
        )}
      </Pressable>
      {on && laid.toInk !== null ? <ToProof /> : null}
      <UnderRow id={i.id} />
    </View>
  )
}

/** Not given: the line it would stand on, like one on a form. Pressing it is how it is given. */
function Missing({ item: i, name, start, onSaid, under }: { item: InfoItem; name: string | null; start: boolean; onSaid: OnSaid; under: ReactNode }) {
  const { c } = useTheme()
  const { large } = useLayout()
  const [open, setOpen] = useState(start)
  const none = i.status === 'none'
  if (open)
    return (
      <View style={{ gap: 10, paddingVertical: 12 }}>
        {i.field === 'sameNameRelative' ? (
          <Text variant="small" tone="muted">
            {i.label}
          </Text>
        ) : null}
        <Text variant="small">{i.helps ? `This would help. ${i.helps}` : i.note}</Text>
        <Form item={i} name={name} change={false} onDone={(words) => (setOpen(false), onSaid(words))} onClose={() => setOpen(false)} />
      </View>
    )
  return (
    <Pressable role="button" accessibilityLabel={`${i.label}: ${none ? 'there is none' : 'not given'}. ${i.helps ?? ''} Add it`} onPress={() => (onSaid(null), setOpen(true))} disabled={!i.actions.includes('add')} style={{ paddingVertical: 7, gap: 6 }}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
        <>
          <View style={{ flexDirection: large ? 'column' : 'row', justifyContent: 'space-between', alignItems: large ? 'flex-start' : 'baseline', columnGap: 16, borderBottomWidth: 1, borderBottomColor: pressed || hovered ? c.ink : c.muted, paddingTop: 6, paddingBottom: 6 }}>
            <Text variant="small" tone="muted" style={{ flexShrink: 1 }}>
              {i.label}
            </Text>
            <Text variant="small" tone={pressed || hovered ? 'ink' : 'faint'}>
              {none ? 'There is none' : 'Not given'}
            </Text>
          </View>
          {under}
        </>
      )}
    </Pressable>
  )
}

/** The field for one thing, wherever it stands. Saving is done where each of them always was. */
function Form({ item: i, name, change, onDone, onClose }: { item: InfoItem; name: string | null; change: boolean; onDone: (words: string | null) => void; onClose: () => void }) {
  const refresh = useRefresh()
  const me = useMe().data?.customer
  const done = (words: string | null) => {
    haptics.success()
    onDone(words)
  }
  if (i.field === 'legalName' && me?.legalName)
    return (
      <View>
        <Name current={me.legalName} signed={needsAuthorization && !!me.authorizedAt} who={name} />
        <Link role="button" label="Close" onPress={onClose} />
      </View>
    )
  if (i.field === 'place' && me?.jurisdiction)
    return (
      <View>
        <Place city={me.city ?? ''} jurisdiction={me.jurisdiction} region={me.region} who={name} />
        <Link role="button" label="Close" onPress={() => (onClose(), void refresh())} />
      </View>
    )
  if (i.field === 'sameNameRelative') return <Namesake onDone={() => done('Saved.')} onCancel={onClose} />
  if (isDetail(i.field)) return <Detail field={i.field} old={change ? i.value : null} cancel="Close" focus onDone={(v) => done(i.field === 'emails' ? `We sent a link to ${v}. Open it there.` : 'Saved.')} onCancel={onClose} />
  return null
}

const FOR: Record<InfoItem['usedFor'][number], string> = {
  letters: 'in letters to companies',
  search: 'to search the sites',
  matching: 'to tell your pages from others',
  opt_out_forms: 'in removal forms',
} as Record<InfoItem['usedFor'][number], string>

/** One item, opened: what can be done with it, what it is for, who has had it so far, and a real letter with it marked. */
export function Trail({ item: i, name, start = null, onSaid }: { item: InfoItem; name: string | null; start?: Doing; onSaid: OnSaid }) {
  const qc = useQueryClient()
  const refresh = useRefresh()
  const laid = useLaid()
  const q = useTrail(i.id)
  const [doing, setDoing] = useState<Doing>(start)
  const has = (a: InfoItem['actions'][number]) => i.actions.includes(a)
  const over = (words: string | null) => {
    haptics.success()
    setDoing(null)
    laid.lay(null)
    onSaid(words)
  }
  const remove = useMutation({
    mutationFn: () => api.removeInformation(i.id),
    onSuccess: (next) => {
      over(`${i.field === 'place' ? 'The city' : (i.value ?? 'It')} is removed.`)
      qc.setQueryData<InformationView>(queryKeys.information, next)
      void refresh()
    },
  })
  const letters = useMutation({ mutationFn: (yes: boolean) => api.setEmailLetters(i.value!, yes), onSuccess: (_r, yes) => (over(yes ? `New letters list ${i.value}.` : `New letters leave ${i.value} out.`), void refresh()) })
  const resend = useMutation({ mutationFn: () => api.resendEmail(i.value!), onSuccess: () => (over(`A new link is on its way to ${i.value}. Look into that inbox.`), void refresh()) })
  const t = q.data
  const used = i.usedFor.map((x) => FOR[x]).filter(Boolean)
  const act = (what: Exclude<Doing, null>) => () => (onSaid(null), setDoing(what))
  if (doing === 'remove')
    return (
      <View style={{ gap: 14 }}>
        <Cap title={`Remove ${i.field === 'place' ? 'the city' : (i.value ?? 'it')}?`} />
        <Text style={{ marginTop: -14 }}>{i.removing}</Text>
        <Actions>
          <Button label="Remove it" loading={remove.isPending} onPress={() => remove.mutate()} />
          <Link role="button" label="Keep it" onPress={() => setDoing(null)} />
        </Actions>
        <Wrong error={remove.error} />
      </View>
    )
  if (doing)
    return (
      <View>
        <Cap title={doing === 'add' ? `Add another: ${i.label.charAt(0).toLowerCase()}${i.label.slice(1)}` : i.label} />
        <Form item={i} name={name} change={doing === 'change'} onDone={over} onClose={() => setDoing(null)} />
      </View>
    )
  return (
    <View>
      <Cap title={i.value ?? i.label}>
        <View style={{ gap: 6 }}>
          <Text variant="small">{i.note}</Text>
          <Text variant="small" tone="muted">
            {t ? t.said : q.error ? 'We could not count who has had it. Try again later.' : 'One moment.'}
            {t?.sites.length ? ` Typed into ${listed([...t.sites.slice(0, 6), ...(t.sites.length > 6 ? [`${t.sites.length - 6} more`] : [])])}.` : ''}
          </Text>
        </View>
      </Cap>
      <View style={{ marginTop: -8, marginBottom: 12 }}>
        <Actions>
          {has('change') ? <Link role="button" label="Change" says={`Change ${i.label.toLowerCase()}`} onPress={act('change')} /> : null}
          {has('remove') ? <Link role="button" label="Remove" says={`Remove ${i.label.toLowerCase()} ${i.value ?? ''}`} onPress={act('remove')} /> : null}
          {has('letters_off') ? <Link role="button" label="Keep out of letters" says={`Keep ${i.value} out of letters`} busy={letters.isPending} onPress={() => letters.mutate(false)} /> : null}
          {has('letters_on') ? <Link role="button" label="Put into letters" says={`Put ${i.value} into letters`} busy={letters.isPending} onPress={() => letters.mutate(true)} /> : null}
          {has('resend') ? <Link role="button" label="Send the link again" says={`Send the link to ${i.value} again`} busy={resend.isPending} onPress={() => resend.mutate()} /> : null}
          {has('add') ? <Link role="button" label="Add another" says={`Add another ${i.label.toLowerCase()}`} onPress={act('add')} /> : null}
        </Actions>
        <Wrong error={letters.error ?? resend.error} />
      </View>
      {t?.letter ? (
        <>
          <Text variant="small" tone="muted" style={{ marginBottom: 10 }}>
            {t.letter.sent && t.letter.at ? `Our letter to ${t.letter.company}, sent ${onDay(t.letter.at)}.` : `The first letter, as it will be, to ${t.letter.company}.`}
          </Text>
          <LetterSheet from="Your mailbox with us" to={t.letter.to} at={t.letter.at} subject={t.letter.subject} text={t.letter.text} marks={t.letter.marks} brief />
        </>
      ) : null}
      <View style={{ marginTop: 18, gap: 8 }}>
        <Text variant="small" tone="muted">
          {`${used.length ? `We use it ${listed(used)}. ` : ''}${i.why}`}
        </Text>
        {i.sentTo.length ? <Text variant="small" tone="muted">{`Who can receive it: ${listed(i.sentTo.map((x, k) => (k ? x.charAt(0).toLowerCase() + x.slice(1) : x)))}.`}</Text> : null}
        <Text variant="small" tone="muted">
          {i.storage}
        </Text>
        {i.fixed ? (
          <Text variant="small" tone="muted">
            {i.fixed}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

/** Nothing opened, on a wide screen. */
export const NoTrail = () => (
  <TextSheet>
    <Text>Open anything on the left to see where it goes, to change it or to remove it.</Text>
  </TextSheet>
)
