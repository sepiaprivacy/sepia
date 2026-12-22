// Mail to the person's Sepia address that did not pass the sender check. The agent never acts on it. These routes let
// the person read it, and vouch for a message that names one of their own requests (the same as the card's
// "It is genuine"): it then goes to the agent's inbox on their word.

import type { SetAsideMail } from '@sepia/contracts'
import type { Hono } from 'hono'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

export function mailboxRoutes(app: Hono<Vars>, deps: Deps): void {
  const { store } = deps

  app.get('/api/mailbox', async (c) => {
    const messages: SetAsideMail[] = await store.setAsideMail(c.get('profileId'), 200)
    return c.json({ messages })
  })

  app.post('/api/mailbox/:id/genuine', async (c) => {
    const userId = c.get('profileId')
    const vouched = await store.vouchForMessage(userId, c.req.param('id'))
    // Only a message that names one of their requests can be vouched for: there is nothing to attach junk to.
    if (!vouched) return c.json({ error: 'not_found' }, 404)
    await store.addEvent(userId, { actor: 'user', kind: 'request_updated', ref: vouched.ref, summary: 'You said a set-aside message is genuine, so your agent will read it.' })
    for (const t of await store.listTasks(userId, 'open')) if (t.ref === vouched.ref && t.kind === 'unclear_reply' && t.options.includes('It is genuine')) await store.resolveTask(userId, t.id, 'It is genuine')
    await deps.jobs.enqueueTurn(userId, { type: 'inbound', messageId: c.req.param('id') })
    return c.json({ ok: true })
  })
}
