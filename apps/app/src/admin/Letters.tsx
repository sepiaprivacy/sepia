import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminOverview } from '@sepia/contracts'
import { admin } from './client'
import { Button } from './parts'
import { REASON_HELP, reasonProblem } from './reason'

/** Hold every letter, or let them go again: the one switch for an incident. Asks for a reason, and once more whether it is meant. */
export function LettersSwitch({ held }: { held: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button kind={held ? 'plain' : 'text'} onPress={() => setOpen(true)}>
        {held ? 'Let letters go again' : 'Hold all letters'}
      </Button>
      {open ? <Ask held={held} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function Ask({ held, onClose }: { held: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const box = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [reason, setReason] = useState('')
  const [sure, setSure] = useState(false)
  useEffect(() => box.current?.showModal(), [])
  const save = useMutation({
    mutationFn: () => admin.letters({ hold: !held, reason: reason.trim(), confirm: true }),
    onSuccess: (letters) => {
      qc.setQueryData<AdminOverview>(['admin', 'overview'], (o) => (o ? { ...o, letters: { ...o.letters, ...letters } } : o))
      box.current?.close()
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['admin'] }),
  })
  const verb = held ? 'Let letters go again' : 'Hold all letters'
  const ready = sure && !reasonProblem(reason)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (ready && !save.isPending) save.mutate()
  }
  return (
    <dialog ref={box} onClose={onClose} aria-labelledby={id}>
      <form onSubmit={submit}>
        <h2 id={id}>{verb}</h2>
        <p>{held ? 'Every letter that waited goes out over the next minutes, for every customer.' : 'No letter and no form goes out for any customer until you let them go again. Email still comes in, and sign-in links still go out.'}</p>
        <ReasonField value={reason} onChange={setReason} />
        <label className="sure">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          {held ? 'Yes, let them go for everybody' : 'Yes, hold them for everybody'}
        </label>
        {save.error ? <p className="bad" role="alert">{save.error.message}</p> : null}
        <div className="row">
          <Button kind="main" type="submit" disabled={!ready} busy={save.isPending}>
            {verb}
          </Button>
          <Button onPress={() => box.current?.close()}>Cancel</Button>
        </div>
      </form>
    </dialog>
  )
}

/** Why somebody does something that is written down for good. */
export function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id}>Reason</label>
      <input id={id} className="find" value={value} maxLength={200} autoComplete="off" aria-describedby={`${id}-help`} onChange={(e) => onChange(e.target.value)} />
      <p id={`${id}-help`} className="help">
        {REASON_HELP}
      </p>
    </div>
  )
}
