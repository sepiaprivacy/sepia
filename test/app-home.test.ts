// What Home says in every state: one sentence, never more than is proven, with the pages counted as the emails count them. The states are
// the ones the API really answered for made-up accounts (apps/app/src/api/scenes).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AsksView, Dashboard, Household, Me, PeopleSearchReport, ProgressView, ReportsView } from '@sepia/contracts'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
const { homeNames, homeNow, homeSaid, shownNames } = await import('../apps/app/src/lib/home')
const { asksSaid, lookAt, onHome, restSaid, saveYes } = await import('../apps/app/src/lib/asks')
const { everyoneSaid } = await import('../apps/app/src/lib/everyone')
type Facts = Parameters<typeof homeSaid>[0]

interface Profile {
  me: Me
  dashboard: Dashboard
  peopleSearch: PeopleSearchReport
  progress: ProgressView
  asks: AsksView
  reports: ReportsView
}
interface Scene {
  at: number
  own: string
  billing: { mode: string; removal: boolean }
  household: Household | null
  profiles: Record<string, Profile>
}
const NAMES = ['searching', 'unsigned', 'first_week', 'busy', 'ask_first', 'quiet', 'nothing_found', 'came_back', 'forms_down', 'letters_held', 'email_bounced', 'paused', 'withdrawn', 'free_audit', 'family', 'stopped'] as const
const scene = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, `../apps/app/src/api/scenes/${name}.json`), 'utf8')) as Scene
function facts(s: Scene, id = s.own, over: Partial<Facts> = {}): Facts {
  const p = s.profiles[id]!
  const c = p.me.customer!
  return {
    name: id === s.own ? null : c.legalName!.split(' ')[0]!,
    setUp: c.onboardingStep === 'done',
    paused: c.status === 'paused',
    revokedAt: c.authorizationRevokedAt,
    stoppedAt: c.stoppedByPersonAt ?? null,
    auditOnly: false,
    standing: { noPlan: s.billing.mode === 'live' && !s.billing.removal, held: p.dashboard.agent.held },
    trouble: p.dashboard.agent.trouble ?? null,
    search: p.peopleSearch,
    progress: p.progress,
    emails: true,
    asked: p.asks.items.length > 0,
    now: s.at,
    ...over,
  }
}
const all = NAMES.flatMap((n) => {
  const s = scene(n)
  return Object.keys(s.profiles).map((id) => ({ n, s, id, f: facts(s, id), p: s.profiles[id]! }))
})

describe('the sentence on Home', () => {
  it('is the standing answer in each state', () => {
    const said = Object.fromEntries(NAMES.map((n) => [n, homeSaid(facts(scene(n))).said]))
    expect(said).toMatchObject({
      searching: 'We are looking for you on 10 sites. Three show you so far.',
      unsigned: 'Five pages show you. Nobody has been asked to remove you yet.',
      first_week: 'Five pages show you. We have asked for four to come down.',
      busy: 'Four of the seven pages that showed you are gone.',
      ask_first: 'Four pages wait for your yes. Two others are gone.',
      quiet: 'All seven pages that showed you are gone.',
      nothing_found: 'No site that answered shows you.',
      came_back: 'One page is back. We have asked for it again.',
      paused: 'Everything is paused.',
      free_audit: 'Five pages show you to anyone who types your name.',
      // Our email comes back: that is the one thing to do, and it changes nothing about the answer.
      email_bounced: 'Four of the seven pages that showed you are gone.',
    })
    expect(said.forms_down).toMatch(/^Our web forms have stopped since \w+\.$/)
    expect(said.withdrawn).toMatch(/^You took your permission back .+\. All new work has stopped\.$/)
  })
  it('claims nothing that is not proven', () => {
    for (const { n, f, p } of all) {
      const { said, more, state } = homeSaid(f)
      const now = homeNow(f, state)
      const words = [said, more, now.what, now.then].join(' ')
      expect(words, n).not.toMatch(/protected|safe\b|taken care of|\bremoved\b|\d+ ?%|undefined|NaN|\bnull\b/i)
      if (/All .* gone|Both .* gone/.test(said)) expect(p.progress.standing.pagesGone, n).toBe(p.progress.standing.pages)
      // Only what we opened again is gone; a company's own word is said as that.
      for (const g of homeNames(f)) for (const x of g.names) {
        const l = p.peopleSearch.sites.flatMap((s) => s.listings).find((y) => y.id === x.listingId)!
        if (g.id === 'gone') expect(l.removedAt, `${n} ${x.name}`).toBeTruthy()
        else expect(l.status, `${n} ${x.name}`).not.toBe('removed')
      }
    }
  })
  it('counts the pages the emails count', () => {
    for (const { n, f, p } of all) {
      const gone = homeNames(f).filter((g) => g.id === 'gone').flatMap((g) => g.names).reduce((k, x) => k + x.pages, 0)
      const shown = homeNames(f).flatMap((g) => g.names).reduce((k, x) => k + x.pages, 0)
      expect(gone, n).toBe(p.progress.standing.pagesGone)
      expect(shown, n).toBe(p.progress.standing.pages)
    }
  })
  it('uses the name for somebody else, and never says "you" of them', () => {
    const s = scene('family')
    const id = Object.keys(s.profiles).find((x) => x !== s.own)!
    const f = facts(s, id)
    const { said, state } = homeSaid(f)
    expect(said).toBe('One of the three pages that showed June is gone.')
    expect([said, homeNow(f, state).then].join(' ')).not.toMatch(/\byou\b/)
    const stopped = scene('stopped')
    const june = facts(stopped, Object.keys(stopped.profiles).find((x) => x !== stopped.own)!)
    expect(homeSaid(june).said).toMatch(/^June asked us to stop /)
  })
  it('puts a site where its worse page stands', () => {
    const f = structuredClone(facts(scene('busy')))
    const site = f.search!.sites.find((x) => x.listings[0]?.status === 'removed')!
    const up = f.search!.sites.find((x) => x.listings[0]?.status === 'submitted')!.listings[0]!
    site.listings.push({ ...up, id: 'second' })
    const g = homeNames(f).find((x) => x.names.some((y) => y.siteId === site.siteId))!
    expect(g.id).toBe('asked')
    expect(g.names.find((y) => y.siteId === site.siteId)!.pages).toBe(2)
  })
  it('names no site as asked where nobody can be asked', () => {
    for (const n of ['unsigned', 'free_audit', 'searching']) expect(homeNames(facts(scene(n))).map((g) => g.word), n).toEqual([null])
  })
  it('asks nothing of a site again without a yes where each removal is asked for', () => {
    const f = structuredClone(facts(scene('came_back')))
    for (const l of f.search!.sites.flatMap((x) => x.listings)) if (l.status === 'submitted') Object.assign(l, { status: 'reappeared' })
    expect(homeSaid(f).said).toBe('One page is back. Shall we ask again?')
    f.search!.mode = 'auto'
    expect(homeSaid(f).said).toBe('One page is back. We ask for it again next.')
  })
  it('says "asked again" only of pages a request went out for since they came back', () => {
    const f = structuredClone(facts(scene('came_back')))
    const site = f.search!.sites.find((x) => x.listings.some((l) => l.returnedAt != null))!
    const back = site.listings.find((l) => l.returnedAt != null)!
    const second = (over: object) => (site.listings = [back, { ...back, id: 'second', ...over }])
    second({ status: 'reappeared' })
    expect(homeSaid(f).said).toBe('Two pages are back. We have asked for one again.')
    // The new request failed, or needs a person: it is only said to be back.
    site.listings = [{ ...back, status: 'failed' }]
    expect(homeSaid(f).said).toBe('One page is back.')
    second({ status: 'manual' })
    expect(homeSaid(f).said).toBe('Two pages are back. We have asked for one again.')
    // Asked before it came back is not asked again.
    site.listings = [{ ...back, askedAt: back.returnedAt! - 1 }]
    expect(homeSaid(f).said).toBe('One page is back.')
  })
  it('calls a page still up only where a look after we asked showed it', () => {
    for (const { n, f } of all) for (const g of homeNames(f)) for (const x of g.names) {
      const l = f.search!.sites.flatMap((s) => s.listings).find((y) => y.id === x.listingId)!
      const seen = l.check?.verdict === 'listed' && l.check.finishedAt > (l.askedAt ?? 0)
      if (g.word?.startsWith('Still up')) expect(seen, `${n} ${x.name}`).toBe(true)
      if (g.word === 'Asked, not checked yet:') expect(seen, `${n} ${x.name}`).toBe(false)
    }
  })
  it('counts the companies that still have time as the emails and Reports do', () => {
    for (const { n, f, p } of all) {
      const s = p.progress.standing
      const waits = s.waiting + s.overdue - s.passed
      expect(p.reports.companies.parts.find((x) => x.part === 'in_time')?.n ?? 0, n).toBe(waits)
      const { then } = homeNow(f, homeSaid(f).state)
      const said = /and (\d+) still (has|have) time/.exec(then)?.[1]
      if (said) expect(Number(said), n).toBe(waits)
    }
  })
  it('on a bad day names only the sites that wait for it, and keeps the rest one press away', () => {
    const groups = (n: string) => {
      const f = facts(scene(n))
      const { now, behind } = shownNames(homeNames(f), homeSaid(f).state, f.trouble)
      expect([...now, ...behind].flatMap((g) => g.names)).toHaveLength(homeNames(f).flatMap((g) => g.names).length)
      return now.map((g) => g.word)
    }
    expect(groups('forms_down')).toEqual(['We ask next:'])
    for (const n of ['paused', 'withdrawn', 'letters_held']) expect(groups(n), n).toEqual([])
    expect(groups('busy').length).toBeGreaterThan(2)
  })
  it('says that nothing went out only when nothing did', () => {
    const f = structuredClone(facts(scene('letters_held')))
    expect(homeSaid(f).said).toBe('Your letters are waiting on our side.')
    expect(homeSaid(f).more).toMatch(/^What was already sent stays as it is\./)
    f.search!.sites = []
    Object.assign(f.progress!.standing, { written: 0, pages: 0, pagesGone: 0 })
    expect(homeSaid(f).more).toMatch(/^Letters have not started yet, and nothing has been sent in your name\./)
  })
  it('promises an email only where one comes', () => {
    const s = scene('searching')
    expect(homeNow(facts(s), 'searching').then).toContain('We email you when it is finished.')
    expect(homeNow(facts(s, s.own, { emails: false }), 'searching').then).toContain('It goes on without you.')
  })
  it('says "Nothing needs you" only when nothing does', () => {
    const s = scene('quiet')
    expect(homeNow(facts(s), 'all_gone').then).toMatch(/^Nothing needs you\. We search again around /)
    expect(homeNow(facts(s, s.own, { asked: true }), 'all_gone').then).not.toContain('Nothing needs you')
  })
})

describe('the one question', () => {
  const asks = (n: string) => Object.values(scene(n).profiles)[0]!.asks.items
  it('is one, and the rest is counted', () => {
    const { one, rest } = onHome(asks('busy'), 'approve')
    expect(one?.kind).toBe('place')
    expect(rest).toBe(asks('busy').length - 1)
    expect(restSaid(rest, true)).toMatch(/ more things would help$/)
  })
  it('does not stand there for somebody who asked us to do it all, unless a site insists or work stops', () => {
    expect(onHome(asks('busy'), 'auto').one).toBeNull()
    expect(onHome(asks('ask_first'), 'auto').one?.kind).toBe('site_needs')
    expect(onHome(asks('email_bounced'), 'auto').one?.kind).toBe('email_bounced')
  })
  it('leaves out what Home’s own button already says', () => {
    for (const n of ['unsigned', 'free_audit', 'searching']) expect(['sign', 'plan', 'setup']).not.toContain(onHome(asks(n), 'approve').one?.kind)
  })
  it('counts in words', () => {
    expect([lookAt(1), lookAt(4), saveYes(1), saveYes(2), saveYes(5)]).toEqual(['Look at the page', 'Look at the four', 'Save, and ask the site', 'Save, and ask both', 'Save, and ask all five'])
    expect(asksSaid([])).toBe('Nothing would help right now.')
  })
})

describe('Home for several people', () => {
  it('says who still has pages, and opens those who can be opened', () => {
    const { said, lines } = everyoneSaid(scene('family').household!.members)
    expect(said).toBe('Two pages are not gone yet, both about June.')
    expect(lines.map((l) => [l.title, l.said, l.open])).toEqual([['You', 'All four pages are gone.', true], ['June', 'One of three is gone.', true]])
  })
  it('says what waits for an answer about somebody, so that nothing is hidden behind a name', () => {
    const [you, june] = scene('stopped').household!.members
    expect(you!.asks!.title).toBe('Is this you in Reno?')
    expect(everyoneSaid([you!, june!]).lines.map((l) => l.waits)).toEqual([you!.asks!.n > 1 ? expect.stringMatching(/^Is this you in Reno\? And /) : 'Is this you in Reno?', null])
    expect(everyoneSaid([you!, june!]).said).toBe('Five pages are not gone yet, for two people.')
  })
  it('never says a number about an adult with a sign-in of their own', () => {
    const [you] = scene('family').household!.members
    const paul = { ...you!, profileId: 'p', name: 'Paul Whitfield', isMe: false, canManage: false, pages: undefined }
    const line = everyoneSaid([you!, paul]).lines[1]!
    expect(line.said).toBe('Has a sign-in of their own. What we find is shown only to them.')
    expect(line.open).toBe(false)
    expect(everyoneSaid([you!, { ...paul, status: 'invited', inviteEmail: 'paul@example.com' }]).lines[1]!.title).toBe('paul@example.com has not joined yet.')
  })
})
