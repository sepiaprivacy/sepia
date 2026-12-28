import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminPlaybookCompany } from '@sepia/contracts'
import { admin } from './client'
import { Button } from './parts'

/** What a press does. `sure`: what it means, asked once more before it is done. */
export interface Choice {
  label: string
  sure: string | null
  run: () => Promise<AdminPlaybookCompany>
}

export const approve = (key: string, id: string, label: string, sure: string | null = null): Choice => ({ label, sure, run: () => admin.decide(key, { id, decision: 'approve', ...(sure ? { confirm: true as const } : {}) }) })
export const decline = (key: string, id: string, label: string, sure: string | null = null): Choice => ({ label, sure, run: () => admin.decide(key, { id, decision: 'decline' }) })
/** An address is not declined but written down as dead: then nothing goes there, also where the register still has it. */
export const dead = (key: string, address: string, label: string, sure: string): Choice => ({ label, sure, run: async () => {
  const told = await admin.tell(key, { facts: [{ kind: 'dead_address', value: { address } }] })
  if (told.refused[0]) throw new Error(told.refused[0].say)
  return told.company
} })

/** The answers the owner can give to one thing. Each is written to the admin log by the server. */
export function Decide({ company, choices }: { company: string; choices: readonly Choice[] }) {
  const qc = useQueryClient()
  const [asked, setAsked] = useState<Choice | null>(null)
  const go = useMutation({
    mutationFn: (c: Choice) => c.run(),
    onSuccess: (after) => {
      setAsked(null)
      qc.setQueryData(['admin', 'company', company], after)
      // The button is gone with what it was about.
      document.querySelector<HTMLElement>('.adm h1')?.focus({ preventScroll: true })
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['admin', 'playbook'] }), qc.invalidateQueries({ queryKey: ['admin', 'overview'] })]),
  })
  const wrong = go.error ? <p className="bad" role="alert">{go.error.message}</p> : null
  if (asked)
    return (
      <>
        <p role="status">{asked.sure}</p>
        <div className="row">
          <Button kind="main" busy={go.isPending} onPress={() => go.mutate(asked)}>
            {asked.label}
          </Button>
          <Button onPress={() => (go.reset(), setAsked(null))}>Cancel</Button>
        </div>
        {wrong}
      </>
    )
  return (
    <>
      <div className="row">
        {choices.map((c) => (
          <Button key={c.label} kind="text" busy={go.isPending} onPress={() => (c.sure ? setAsked(c) : go.mutate(c))}>
            {c.label}
          </Button>
        ))}
      </div>
      {wrong}
    </>
  )
}
