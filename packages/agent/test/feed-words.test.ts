// What the person reads in the activity feed and on a request's timeline (and in the complaint packet they file) is
// written for them: no tool names, no reply kinds or states as code writes them, nothing addressed to the model.

import { REPLY_KINDS, REPLY_WORDS, STATE_WORDS } from '@sepia/core'
import { describe, expect, it } from 'vitest'
import { call, say } from '../src/testing/index.ts'
import { DAY, firstLetters, setup, USER } from './fixture.ts'

const twice = (messageId: string, kind: string, quote: string) => [call('read_inbox'), call('record_reply', { messageId, kind, quote }), say('Done.'), call('read_inbox'), call('record_reply', { messageId, kind, quote }), say('Done.')]

async function reply(text: string, kind: string, quote: string, steps = [] as ReturnType<typeof call>[]) {
  const s = setup({ env: { FORMS_PER_DAY: '0' } })
  await firstLetters(s, 1)
  s.advance(DAY)
  const m = await s.replyFrom('bigbroker', text)
  if (kind === 'deleted' || kind === 'unclear') s.model.queue(...twice(m, kind, quote))
  else s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind, quote }), ...steps, say('Done.'))
  await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
  return s.store.events.filter((e) => e.kind !== 'agent.rejected').map((e) => e.summary)
}

const CODE = /\b(fill_form|open_verification_link|record_reply|wants_\w+|wants form|wants id|form needed|the customer|Request is now)\b|req-[0-9a-f]+/

describe('the feed is written for the person', () => {
  it('a broker that wants its web form used', async () => {
    const feed = await reply('Please use our online form at https://bigbroker.com/privacy/request instead.', 'wants_form', 'Please use our online form')
    expect(feed.at(-1)).toBe('Big Broker replied: they want their web form used ("Please use our online form"). Your agent fills in their web form next.')
    for (const line of feed) expect(line).not.toMatch(CODE)
  })

  it('a deletion, read twice', async () => {
    const feed = await reply('We have deleted all of your personal data.', 'deleted', 'We have deleted all of your personal data')
    expect(feed.at(-1)).toBe('Big Broker replied: the data is deleted ("We have deleted all of your personal data"). The request is closed as deleted.')
    expect(feed.some((l) => l.includes('reads it a second time before the request is closed'))).toBe(true)
    for (const line of feed) expect(line).not.toMatch(CODE)
  })

  it('a reply nobody could sort says that a card asks about it', async () => {
    const feed = await reply('Ticket 4471 was moved to tier 2.', 'unclear', '')
    expect(feed.at(-1)).toBe('Big Broker replied: not clear what it means. A card asks you about it.')
    for (const line of feed) expect(line).not.toMatch(CODE)
  })

  it('a call the model got wrong is written down apart, with the tool it was about, and not in the feed', async () => {
    const s = setup()
    await firstLetters(s, 1)
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'We received your request.')
    s.model.queue(call('fill_form', { ref: 'req-nope' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const wrong = s.store.events.filter((e) => e.summary.includes('req-nope'))
    expect(wrong.map((e) => [e.kind, (e.data as { tool?: string }).tool])).toEqual([['agent.rejected', 'fill_form']])
  })

  it('a reading of a message that is unknown, a people-search confirmation or already recorded is not in the feed either', async () => {
    const s = setup({ env: { FORMS_PER_DAY: '0' } })
    await firstLetters(s, 1)
    s.advance(DAY)
    const m = await s.replyFrom('bigbroker', 'We received your request.')
    const read = call('record_reply', { messageId: m, kind: 'acknowledged', quote: 'We received your request' })
    s.model.queue(call('read_inbox'), read, read, call('record_reply', { messageId: 'nope', kind: 'unclear' }), say('Done.'))
    await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    const rejected = s.store.events.filter((e) => e.summary.startsWith('Rejected a '))
    expect(rejected.map((e) => [e.kind, e.summary])).toEqual([['agent.rejected', 'Rejected a duplicate classification.'], ['agent.rejected', 'Rejected a classification for an unknown message.']])
    expect(s.store.events.filter((e) => e.kind === 'agent.record_reply')).toHaveLength(1)
  })

  it('a second refusal says once that it goes into the packet, and for whom', async () => {
    const s = setup({ env: { FORMS_PER_DAY: '0' } })
    await firstLetters(s, 1)
    for (const text of ['We refuse your request.', 'We still refuse your request.']) {
      s.advance(DAY)
      const m = await s.replyFrom('bigbroker', text)
      s.model.queue(call('read_inbox'), call('record_reply', { messageId: m, kind: 'refused', quote: text.replace(/\.$/, '') }), say('Done.'))
      await s.runner.runTurn(USER, { type: 'inbound', messageId: m })
    }
    expect(await s.requestFor('bigbroker')).toMatchObject({ state: 'complaint_ready' })
    expect(s.store.events.filter((e) => e.kind === 'agent.record_reply').at(-1)!.summary).toBe('Big Broker replied: they refused ("We still refuse your request"). Added to the complaint packet for the California Privacy Protection Agency.')
  })

  it('every reply kind has words, and none of them is the code for it', () => {
    for (const k of REPLY_KINDS) expect(REPLY_WORDS[k]).not.toMatch(/_|wants /)
    for (const w of Object.values(STATE_WORDS)) expect(w).not.toMatch(/_|—/)
  })
})
