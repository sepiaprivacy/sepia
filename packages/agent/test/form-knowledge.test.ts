// Known ways through a form go along with the first try of a form, and with nothing else.

import { describe, expect, it } from 'vitest'
import type { FillRequest } from '@sepia/contracts'
import { fillOnce } from '../src/forms.ts'
import type { AgentPlaybook } from '../src/playbook.ts'
import type { Turn } from '../src/turn.ts'
import { createFakeBrowser } from '../src/testing/index.ts'

const known = { recipes: [], company: ['Acme Data'] }

async function sent(req: Partial<FillRequest>, target: string, recipesFor?: AgentPlaybook['recipesFor']) {
  const browser = createFakeBrowser()
  const errors: string[] = []
  const turn = { browser, userId: 'u', store: {}, playbook: recipesFor ? { recipesFor } : undefined, logError: (m: string) => errors.push(m) } as unknown as Turn
  const result = await fillOnce(turn, { url: 'https://acme.example/form?x=1', values: {}, goal: 'g', kind: 'form', ...req }, { kind: 'form', ref: 'req-1', target })
  return { call: browser.calls[0]!, result, errors }
}

describe('what goes along with a form', () => {
  it('the ways known for that broker or site at that address', async () => {
    const asked: string[][] = []
    const book: AgentPlaybook['recipesFor'] = async (subject, url) => (asked.push([subject, url]), known)
    expect((await sent({}, 'acme', book)).call).toMatchObject(known)
    await sent({}, 'ps:spokeo', book)
    expect(asked).toEqual([['broker:acme', 'https://acme.example/form?x=1'], ['ps:spokeo', 'https://acme.example/form?x=1']])
  })

  it('nothing for a mailed link or a second try with the stronger model, and nothing without a playbook', async () => {
    const never: AgentPlaybook['recipesFor'] = async () => { throw new Error('not to be asked') }
    for (const req of [{ kind: 'confirm' as const }, { model: 'strong' }]) {
      const { call, errors } = await sent(req, 'acme', never)
      expect(call).not.toHaveProperty('recipes')
      expect(errors).toEqual([])
    }
    expect((await sent({}, 'acme')).call).not.toHaveProperty('recipes')
  })

  it('a playbook that is down does not stop the form', async () => {
    const { call, result, errors } = await sent({}, 'acme', async () => { throw new Error('down') })
    expect(call).not.toHaveProperty('recipes')
    expect(result.outcome).toBe('submitted')
    expect(errors).toEqual(['the playbook could not be read'])
  })
})
