import { useState } from 'react'
import { View } from 'react-native'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminOverview } from '@sepia/contracts'
import { Overlay } from '../components/Overlay'
import { Text } from '../components/Text'
import { Button, Checkbox, Field, Notice } from '../components/ui'
import { radius, space } from '../theme/tokens'
import { admin } from './client'
import { REASON_HELP, reasonProblem } from './reason'

/** Hold every letter, or let them go again: the one switch for an incident. Asks for a reason, and once more whether it is meant. */
export function LettersSwitch({ held }: { held: boolean }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [sure, setSure] = useState(false)
  const save = useMutation({
    mutationFn: () => admin.letters({ hold: !held, reason: reason.trim(), confirm: true }),
    onSuccess: (letters) => {
      qc.setQueryData<AdminOverview>(['admin', 'overview'], (o) => (o ? { ...o, letters: { ...o.letters, ...letters } } : o))
      close()
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['admin'] }),
  })
  const close = () => {
    setOpen(false)
    setReason('')
    setSure(false)
    save.reset()
  }
  const verb = held ? 'Let letters go again' : 'Hold all letters'
  const problem = reasonProblem(reason)
  return (
    <>
      <Button label={verb} variant={held ? 'primary' : 'danger'} size="sm" onPress={() => setOpen(true)} />
      <Overlay visible={open} onClose={close} label={verb} style={{ justifyContent: 'center', padding: space.lg }} boxStyle={{ maxWidth: 480, borderRadius: radius.lg, padding: space.xl, gap: space.lg }}>
        <Text variant="title" style={{ fontSize: 24, lineHeight: 30 }}>
          {verb}
        </Text>
        <Text variant="callout" tone="muted">
          {held ? 'Every letter that waited goes out over the next minutes, for every customer.' : 'No letter and no form goes out for any customer until somebody lets them go again. Email still comes in, and sign-in links still go out.'}
        </Text>
        <Field label="Reason" value={reason} onChangeText={setReason} maxLength={200} help={REASON_HELP} autoComplete="off" />
        <Checkbox checked={sure} onChange={setSure} label={held ? 'Yes, let them go for everybody' : 'Yes, hold them for everybody'}>
          <Text variant="callout">{held ? 'Yes, let them go for everybody' : 'Yes, hold them for everybody'}</Text>
        </Checkbox>
        {save.error ? <Notice tone="danger">{save.error.message}</Notice> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.sm }}>
          <Button label="Cancel" variant="secondary" onPress={close} />
          <Button label={verb} variant={held ? 'primary' : 'danger'} disabled={!sure || !!problem} loading={save.isPending} onPress={() => save.mutate()} />
        </View>
      </Overlay>
    </>
  )
}
