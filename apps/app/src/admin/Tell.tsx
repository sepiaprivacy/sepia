import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminPlaybookCompany } from '@sepia/contracts'
import { admin } from './client'
import { Button } from './parts'
import { factSays } from './playbook-say'
import { asNote, AT_ONCE, replaces, understand } from './playbook-words'
import { listed } from './words'

/** The owner corrects or adds something in plain words, and sees how it was understood before it is saved. */
export function Tell({ company }: { company: AdminPlaybookCompany }) {
  const qc = useQueryClient()
  const id = useId()
  const [text, setText] = useState('')
  const [notes, setNotes] = useState<readonly string[]>([])
  const [sure, setSure] = useState(false)
  const [refused, setRefused] = useState<string[]>([])
  const [saved, setSaved] = useState(false)
  const all = understand(text).filter((t, i, a) => !notes.includes(t.from) || a.findIndex((x) => x.from === t.from) === i).map((t) => (notes.includes(t.from) ? asNote(t.from) : t))
  const told = all.slice(0, AT_ONCE)
  const mailbox = told.some((t) => t.kind === 'contact_email')
  const save = useMutation({
    mutationFn: () => admin.tell(company.key, { facts: told.map(({ kind, value }) => ({ kind, value })), ...(mailbox ? { confirm: true as const } : {}) }),
    onSuccess: (r) => {
      qc.setQueryData(['admin', 'company', company.key], r.company)
      const no = new Set(r.refused.map((x) => told[x.index]?.from))
      setRefused(r.refused.map((x) => x.say))
      setSaved(r.refused.length < told.length)
      // What was taken leaves the field. What was not, and what was too much for one time, stays.
      setText([...new Set([...told.filter((t) => no.has(t.from)), ...all.slice(AT_ONCE)].map((t) => t.from))].join(' '))
      setSure(false)
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['admin', 'playbook'] }),
  })
  const ready = told.length > 0 && (!mailbox || sure)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (ready && !save.isPending) save.mutate()
  }
  return (
    <form className="tell" onSubmit={submit}>
      <div>
        <label htmlFor={id}>What is different, or missing?</label>
        <textarea id={id} className="find" value={text} maxLength={1000} aria-describedby={`${id}-help`} onChange={(e) => (setText(e.target.value), setRefused([]), setSaved(false), save.reset())} />
        <p id={`${id}-help`} className="help">
          In plain words, such as “It wants its form” or “privacy@… no longer works”. About the company only, never about a customer.
        </p>
      </div>
      {told.length ? (
        <div aria-live="polite">
          <p className="quiet">This will be written down:</p>
          <ul className="plain">
            {told.map((t) => {
              const old = replaces(t, company.entry.facts)
              const note = t.kind === 'nuance'
              return (
                <li key={`${t.kind} ${JSON.stringify(t.value)}`}>
                  {note ? `As a note: “${factSays(t)}”` : factSays(t)}
                  {old.length ? <span className="quiet"> It takes the place of: {listed(old.map((f) => factSays(f).replace(/\.$/, '')))}.</span> : null}{' '}
                  {note && !notes.includes(t.from) ? null : <Button kind="text" onPress={() => setNotes(note ? notes.filter((n) => n !== t.from) : [...notes, t.from])}>{note ? 'Not as a note' : 'Keep it as a note instead'}</Button>}
                </li>
              )
            })}
          </ul>
          {all.length > told.length ? <p className="quiet">{AT_ONCE} at a time. The rest stays in the field.</p> : null}
        </div>
      ) : null}
      {mailbox ? (
        <label className="sure">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          Yes, send every new letter to {company.name} there
        </label>
      ) : null}
      {save.error ? <p className="bad" role="alert">{save.error.message}</p> : null}
      {refused.map((say) => (
        <p key={say} className="bad" role="alert">
          Not taken: {say}
        </p>
      ))}
      <div className="row">
        <Button type="submit" disabled={!ready} busy={save.isPending}>
          Write it down
        </Button>
        <span role="status">{saved ? 'Written down. The agents read it from now on.' : ''}</span>
      </div>
    </form>
  )
}
