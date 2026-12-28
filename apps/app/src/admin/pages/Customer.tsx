import { useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { AdminCustomerDetail } from '@sepia/contracts'
import { admin } from '../client'
import { ReasonField } from '../Letters'
import { A, Button, Copy, customerAt, Page, Section, Timeline, Trouble, useAdmin } from '../parts'
import { reasonProblem } from '../reason'
import { customerFix, customerMoney, customerSaid, waitsFor } from '../say'
import { customerLines } from '../timeline'
import { count, month } from '../words'

/** Is this one being served, what waits, and what do they leave? */
export function Customer({ number }: { number: string }) {
  const q = useAdmin(['customer', number], () => admin.customer(number), { once: true })
  const c = q.data
  if (!c) return <Page title={`Customer ${number}`} said={null}><Trouble q={q} /></Page>
  const waits = waitsFor(c)
  const lines = customerLines(c)
  return (
    <Page title={`Customer ${c.number}`} said={customerSaid(c)}>
      {waits.length ? (
        <Section title="Waiting on">
          <dl className="waits">
            {waits.map((w) => (
              <div key={w.who}>
                <dt className={w.bad ? 'bad' : undefined}>{w.who}</dt>
                <dd>
                  {w.what} {w.who === 'You' ? <Copy text={customerFix(c)} label="Copy the fix instructions" /> : null}
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      ) : null}
      <Section title="Money">
        <p className={`text${c.trouble.includes('loss') ? ' bad' : ''}`}>{customerMoney(c)}</p>
        <p className="text quiet">
          {c.people > 1 ? `The plan is for ${count(c.people, 'person', 'people')}. ` : ''}Joined in {month(c.joined)}. {c.payer !== null ? <A to={customerAt(c.payer)}>Open customer {c.payer}</A> : null}
        </p>
      </Section>
      {lines.length ? (
        <Section title="What happened">
          <Timeline lines={lines} first={12} />
        </Section>
      ) : null}
      <div className="stack small">
        {c.kind === 'login' ? <Address c={c} /> : null}
        <p className="quiet">
          <A to={`/admin/activity?q=${c.number}`}>All problems and actions for customer {c.number}</A>
        </p>
        <p className="quiet">Opening this page was logged.</p>
      </div>
    </Page>
  )
}

/** The one personal thing in the panel. Asked for with a reason, shown on this page only, and gone when it is left. */
function Address({ c }: { c: AdminCustomerDetail }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // What was pressed or typed in is gone then: the focus goes to what came instead.
  const show = useMutation({ mutationFn: () => admin.email(String(c.number), reason.trim()), gcTime: 0, onSuccess: () => box.current?.focus() })
  const bad = reasonProblem(reason)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!bad && !show.isPending) show.mutate()
  }
  const close = () => (show.reset(), setReason(''), setOpen(false))
  return (
    <div>
      {show.data ? null : (
        <button type="button" className="btn text" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
          Show their email address
        </button>
      )}
      <div ref={box} tabIndex={-1} role="status" className="row">
        {show.data ? (
          <>
            <strong>{show.data.email}</strong>
            <Button onPress={close}>Hide</Button>
          </>
        ) : null}
      </div>
      {open && !show.data ? (
        <form className="short" onSubmit={submit}>
          <ReasonField value={reason} onChange={setReason} />
          {show.error ? <p className="bad" role="alert">{show.error.message}</p> : null}
          <div>
            <Button type="submit" disabled={bad} busy={show.isPending}>
              Show it
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
