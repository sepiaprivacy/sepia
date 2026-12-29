import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { View, type TextInput } from 'react-native'
import { useMutation } from '@tanstack/react-query'
import type { SearchHintsInput } from '@sepia/contracts'
import { api, useRefresh } from '../api'
import { Text } from '../components/Text'
import { Actions, Button, Field, Link, Segmented } from '../components/ui'
import { Wrong } from '../frame/Answered'
import { haptics } from '../lib/haptics'
import { hintsWith, TAKES, type DetailField } from './save'

/** Whether a relative has the same name: yes, and born when, or no. */
export function Namesake({ button = 'Save', onDone, onCancel }: { button?: string; onDone: () => void; onCancel?: () => void }) {
  const refresh = useRefresh()
  const [has, setHas] = useState<'yes' | 'no' | ''>('')
  const [year, setYear] = useState('')
  const ok = has === 'no' || (has === 'yes' && (year.trim() === '' || /^(18[5-9]|19\d|20[0-2])\d$/.test(year.trim())))
  const save = useMutation({
    mutationFn: () => api.saveSearchHints({ sameNameRelative: { has: has === 'yes', ...(has === 'yes' && year.trim() ? { birthYear: Number(year.trim()) } : {}) } }),
    onSuccess: async () => {
      haptics.success()
      await refresh()
      onDone()
    },
  })
  return (
    <View style={{ gap: 14 }}>
      <Segmented label="A relative with the same name" value={has as 'yes' | 'no'} onChange={setHas} options={[{ id: 'yes', label: 'Yes, there is one' }, { id: 'no', label: 'No' }]} />
      {has === 'yes' ? <Field label="Their birth year, if you know it" value={year} onChangeText={setYear} keyboardType="number-pad" placeholder="1951" maxLength={4} error={ok ? null : 'Four digits, like 1951.'} /> : null}
      <Actions>
        <Button label={button} disabled={!ok} loading={save.isPending} onPress={() => save.mutate()} />
        {onCancel ? <Link role="button" label="Not now" onPress={onCancel} /> : null}
      </Actions>
      <Wrong error={save.error} otherwise="Could not save it. Try again." />
    </View>
  )
}

/** One detail, typed where it is asked for. `old`: the value it replaces. */
export function Detail({ field, old = null, button = 'Save', cancel = 'Not now', label, focus, onDone, onCancel }: { field: DetailField; old?: string | null; button?: string; cancel?: string; label?: string; focus?: boolean; onDone: (value: string) => void; onCancel?: () => void }) {
  const refresh = useRefresh()
  const takes = TAKES[field]
  const [value, setValue] = useState(old && field !== 'emails' && takes.ok(old) ? old : '')
  const [tried, setTried] = useState(false)
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  // Opened by a press on "Change" or "Add": the next thing is to type.
  useEffect(() => {
    if (focus) input.current?.focus()
  }, [focus])
  const v = value.trim()
  const save = useMutation({
    mutationFn: async () => {
      if (field === 'emails') return void (await api.addEmail(v))
      const now: SearchHintsInput = await api.searchHints()
      await api.saveSearchHints(hintsWith(now, field, v, old))
    },
    onSuccess: async () => {
      haptics.success()
      setValue('')
      await refresh()
      onDone(v)
    },
  })
  const submit = () => (takes.ok(v) ? save.isPending || save.mutate() : setTried(true))
  return (
    <View style={{ gap: 14 }}>
      <Field ref={input} label={label ?? takes.label} value={value} onChangeText={setValue} placeholder={takes.placeholder} maxLength={takes.max} keyboardType={takes.numbers} inputMode={field === 'emails' ? 'email' : undefined} autoCapitalize={field === 'emails' ? 'none' : 'words'} autoCorrect={false} autoComplete="off" error={tried && !takes.ok(v) ? takes.wrong : null} onSubmitEditing={submit} />
      {field === 'emails' ? <Text variant="small" tone="muted">We send a link to it. Letters list it once you have opened the link.</Text> : null}
      <Actions>
        <Button label={button} loading={save.isPending} onPress={submit} />
        {onCancel ? <Link role="button" label={cancel} onPress={onCancel} /> : null}
      </Actions>
      <Wrong error={save.error} otherwise="Could not save it. Try again." />
    </View>
  )
}
