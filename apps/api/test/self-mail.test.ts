// Self mode and the person's own mailbox: delivery failure notices that arrive as mail, and a mailbox whose settings
// do not work. Needs DATABASE_URL. The notices are the fixtures of packages/mail (provider formats, example names).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Dashboard } from '@sepia/contracts'
import { transition } from '@sepia/core'
import { brokerHasForm } from '@sepia/agent'
import { parseInbound, type MailProblem } from '@sepia/mail'
import { handleInbound } from '../src/inbound.ts'
import { checkMailbox, MAILBOX_TASK_TITLE } from '../src/mail-health.ts'
import { pollMail } from '../src/runtime.ts'
import { BROKERS } from '../src/views.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const ME = 'me@example.com'
/** A provider's failure notice from the fixtures. `failed`: the address it says could not be reached (the fixtures name a made-up one). */
const notice = (name: string, failed?: string) => {
  const raw = readFileSync(join(import.meta.dirname, '../../../packages/mail/test/fixtures', name), 'utf8')
  return parseInbound(Buffer.from(failed ? raw.replace(/privacy@(?:gone|closed)-broker\.example/g, failed) : raw), { to: ME, auth: 'authentication-results' })
}

describe.skipIf(!DATABASE_URL)('self mode: bounce notices in the mailbox', () => {
  let h: Harness
  const sentLetter = async (messageId: string, pick: (hasForm: boolean) => boolean) => {
    const req = (await h.deps.store.listRequests('local')).find((r) => r.channel === 'email' && r.state === 'draft' && pick(brokerHasForm(BROKERS.get(r.brokerId)!)))!
    await h.deps.store.saveRequest('local', transition(req, { type: 'sent', at: Date.now() }).request)
    // The letter went to the address the broker is listed at, and that is the address the notice will name.
    const listed = BROKERS.get(req.brokerId)!.email!
    await h.deps.store.addMessage('local', { ref: req.ref, direction: 'out', messageId, mail: { from: ME, to: listed, subject: 'Deletion request', text: 'Please delete.' } })
    return { ref: req.ref, listed }
  }
  const kinds = async (ref: string) => (await h.deps.store.listEvents('local', { ref })).map((e) => e.kind)

  beforeAll(async () => {
    h = await setup('self')
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca' })
    await h.call('POST', '/api/onboarding/emails', { address: ME })
    await h.call('POST', '/api/onboarding/approve')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('a failure notice for a letter we sent moves that broker to its web form, without waiting for the deadline', async () => {
    const { ref, listed } = await sentLetter('<aaaaaaaaaaaaaaaaaaaaaaaaaa@example.org>', (hasForm) => hasForm)
    h.mail.inject(await notice('bounce-gmail-style.eml', listed))
    await pollMail(h.deps)

    expect((await h.deps.store.getRequest('local', ref))!.state).toBe('form_needed')
    expect(await kinds(ref)).toContain('letter_bounced')
    // It is not a broker reply: nothing is stored as mail, and the agent is not asked to read it.
    expect((await h.deps.store.listMessages('local', { ref })).filter((m) => m.direction === 'in')).toEqual([])
  })

  it('a broker with no web form is closed as bounced, and a Postfix-style notice works the same way', async () => {
    const { ref, listed } = await sentLetter('<bbbbbbbbbbbbbbbbbbbbbbbbbb@example.org>', (hasForm) => !hasForm)
    expect(await handleInbound(h.deps, await notice('bounce-postfix-style.eml', listed))).toEqual({ status: 'bounce', userId: 'local', ref, permanent: true })
    expect((await h.deps.store.getRequest('local', ref))!.state).toBe('bounced')
  })

  it('a delay notice is written on the timeline and changes nothing else', async () => {
    const { ref } = await sentLetter('<cccccccccccccccccccccccccc@example.org>', () => true)
    expect(await handleInbound(h.deps, await notice('bounce-delayed.eml'))).toMatchObject({ status: 'bounce', ref, permanent: false })
    expect((await h.deps.store.getRequest('local', ref))!.state).toBe('sent')
    expect(await kinds(ref)).toContain('letter_soft_bounce')
  })

  it('a notice about a message this mailbox never sent is private mail: dropped, nothing changes', async () => {
    const before = (await h.deps.store.listRequests('local')).map((r) => r.state).join()
    expect(await handleInbound(h.deps, await notice('bounce-plain-text.eml'))).toEqual({ status: 'ignored' })
    expect((await h.deps.store.listRequests('local')).map((r) => r.state).join()).toBe(before)
  })
})

describe.skipIf(!DATABASE_URL)('self mode: a mailbox that does not work is shown, not just logged', () => {
  let h: Harness
  let problems: MailProblem[] = []
  let check = async () => problems
  const card = async () => (await h.call<Dashboard>('GET', '/api/dashboard')).json.tasks.filter((t) => t.title === MAILBOX_TASK_TITLE)
  const health = async () => (await h.call('GET', '/api/health')).json.mail

  beforeAll(async () => {
    h = await setup('self', { mailCheck: () => check() })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('health says nothing is known before the first check', async () => {
    expect(await health()).toEqual({ ok: null, checkedAt: null, problems: [] })
  })

  it('a wrong setting found at start-up becomes one card that names the setting', async () => {
    problems = [{ side: 'imap', kind: 'auth', message: 'imap.example.org did not accept IMAP_USER and IMAP_PASS. Use an app password.' }]
    await checkMailbox(h.deps)
    await checkMailbox(h.deps)

    const cards = await card()
    expect(cards).toHaveLength(1)
    expect(cards[0]!.body).toContain('IMAP_USER and IMAP_PASS')
    expect(cards[0]!.options).toEqual([])
    // Health names the half and the kind only: no host names, no messages.
    expect(await health()).toEqual({ ok: false, checkedAt: expect.any(Number), problems: [{ side: 'imap', kind: 'auth' }] })
  })

  it('the card closes by itself when the mailbox works again', async () => {
    problems = []
    await pollMail(h.deps)
    expect(await card()).toEqual([])
    expect((await health()).ok).toBe(true)
    expect((await h.deps.store.listEvents('local', {})).map((e) => e.kind)).toEqual(expect.arrayContaining(['mailbox_problem', 'mailbox_ok']))
  })

  it('one failed mail check is a blip; three in a row put the card up', async () => {
    const poll = h.mail.poll.bind(h.mail)
    h.mail.poll = async () => {
      throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:993'), { code: 'ECONNREFUSED' })
    }
    problems = [{ side: 'imap', kind: 'connect', message: 'Could not reach IMAP_HOST imap.example.org on IMAP_PORT 993.' }]
    await expect(pollMail(h.deps)).rejects.toThrow(/ECONNREFUSED/)
    await expect(pollMail(h.deps)).rejects.toThrow()
    expect(await card()).toEqual([])
    await expect(pollMail(h.deps)).rejects.toThrow()
    expect((await card())[0]?.body).toContain('IMAP_HOST imap.example.org on IMAP_PORT 993')
    await expect(pollMail(h.deps)).rejects.toThrow()
    expect(await card()).toHaveLength(1)

    h.mail.poll = poll
    await pollMail(h.deps)
    expect(await card()).toEqual([])
  })

  it('tapping "Got it" does not hide a mailbox that is still broken: the next failed check puts the card back', async () => {
    const poll = h.mail.poll.bind(h.mail)
    h.mail.poll = async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:993')
    }
    let logins = 0
    check = async () => (logins++, problems)
    for (let i = 0; i < 3; i++) await expect(pollMail(h.deps)).rejects.toThrow()
    const [up] = await card()
    expect((await h.call('POST', `/api/tasks/${up!.id}/resolve`, {})).status).toBe(200)
    expect(await card()).toEqual([])

    await expect(pollMail(h.deps)).rejects.toThrow()
    const back = await card()
    expect(back).toHaveLength(1)
    expect(back[0]!.id).not.toBe(up!.id)
    expect((await health()).ok).toBe(false)
    // The mailbox is not logged in to on every failed check, only on the third and then every 15 minutes.
    await expect(pollMail(h.deps)).rejects.toThrow()
    expect(logins).toBe(1)
    h.deps.mailHealth.loginAt = Date.now() - 16 * 60_000
    await expect(pollMail(h.deps)).rejects.toThrow()
    expect(logins).toBe(2)
    expect(await card()).toHaveLength(1)

    h.mail.poll = poll
    problems = []
    await pollMail(h.deps)
    expect(await card()).toEqual([])
  })

  describe('a wrong sending (SMTP) setting', () => {
    const SMTP: MailProblem = { side: 'smtp', kind: 'auth', message: 'smtp.example.org did not accept SMTP_USER and SMTP_PASS. Use an app password.' }
    const events = async () => (await h.deps.store.listEvents('local', {})).map((e) => e.kind)

    it('is not cleared by a mail check that succeeds: reading works, letters still cannot go out', async () => {
      const okBefore = (await events()).filter((k) => k === 'mailbox_ok').length
      problems = [SMTP]
      await checkMailbox(h.deps)
      expect((await card())[0]!.body).toContain('SMTP_USER and SMTP_PASS')

      await pollMail(h.deps)
      await pollMail(h.deps)
      expect(await card()).toHaveLength(1)
      expect(await health()).toEqual({ ok: false, checkedAt: expect.any(Number), problems: [{ side: 'smtp', kind: 'auth' }] })
      expect((await events()).filter((k) => k === 'mailbox_ok')).toHaveLength(okBefore)
    })

    it('comes back after "Got it" too, although the mail checks succeed', async () => {
      const [up] = await card()
      await h.call('POST', `/api/tasks/${up!.id}/resolve`, {})
      expect(await card()).toEqual([])
      await pollMail(h.deps)
      expect((await card())[0]!.body).toContain('SMTP_USER and SMTP_PASS')
    })

    it('when reading breaks too and then recovers, the card names what is still wrong, and only that', async () => {
      const poll = h.mail.poll.bind(h.mail)
      h.mail.poll = async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:993')
      }
      problems = [SMTP, { side: 'imap', kind: 'connect', message: 'Could not reach IMAP_HOST imap.example.org on IMAP_PORT 993.' }]
      for (let i = 0; i < 3; i++) await expect(pollMail(h.deps)).rejects.toThrow()
      expect((await card())[0]!.body).toContain('IMAP_HOST')

      h.mail.poll = poll
      problems = [SMTP]
      await pollMail(h.deps)
      const cards = await card()
      expect(cards).toHaveLength(1)
      expect(cards[0]!.body).toContain('SMTP_USER and SMTP_PASS')
      expect(cards[0]!.body).not.toContain('IMAP_HOST')
      expect((await health()).problems).toEqual([{ side: 'smtp', kind: 'auth' }])
    })

    it('clears when a later login passes, without a restart', async () => {
      problems = []
      await pollMail(h.deps)
      // Logged in a moment ago: not again yet.
      expect((await health()).ok).toBe(false)
      h.deps.mailHealth.loginAt = Date.now() - 16 * 60_000
      await pollMail(h.deps)
      expect(await card()).toEqual([])
      expect((await health()).ok).toBe(true)
    })
  })
})

describe.skipIf(!DATABASE_URL)('self mode: before the start-up login has answered', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('self', { mailCheck: async () => [{ side: 'smtp', kind: 'connect', message: 'Could not reach SMTP_HOST smtp.example.org on SMTP_PORT 587.' }] })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('a mail check that succeeds first does not report the mailbox as working', async () => {
    await pollMail(h.deps)
    expect((await h.call('GET', '/api/health')).json.mail.ok).toBeNull()
    await checkMailbox(h.deps)
    await pollMail(h.deps)
    expect((await h.call('GET', '/api/health')).json.mail).toMatchObject({ ok: false, problems: [{ side: 'smtp', kind: 'connect' }] })
  })
})

describe.skipIf(!DATABASE_URL)('outside self mode', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('health carries no mailbox status, and a failing mail check opens no card for anyone', async () => {
    expect((await h.call('GET', '/api/health')).json).not.toHaveProperty('mail')
    h.mail.poll = async () => {
      throw new Error('mailpit is down')
    }
    for (let i = 0; i < 4; i++) await expect(pollMail(h.deps)).rejects.toThrow('mailpit is down')
    expect(h.deps.mailHealth.ok).toBe(false)
  })
})
