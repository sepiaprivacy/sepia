// Every state the signed-in app has to show, built as a made-up account and read through the API's own functions (scripts/scenes.ts).
// What must hold in all of them: the numbers agree with each other and with the emails, nothing claims more than is proven, and no
// sentence holds a date, a gap or somebody else's name.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stillInTime } from '@sepia/contracts'
import { buildScene, captureScene, SCENES, type Scene, type SceneProfile } from '../scripts/scenes.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

/** Every sentence the server wrote for these places. What a site or a company wrote is left out. */
function sentences(p: SceneProfile): string[] {
  const { news, asks, information: info, reports } = p
  const story = (steps: { title: string; detail: string }[]) => steps.flatMap((s) => [s.title, s.detail])
  return [
    ...news.items.flatMap((i) => [i.title, i.detail]),
    ...asks.items.flatMap((a) => [a.title, a.why, a.effect, a.effectNo ?? '']),
    ...info.groups.flatMap((g) => [g.title, ...g.items.flatMap((i) => [i.label, i.note, i.helps ?? '', i.removing ?? '', i.fixed ?? ''])]),
    ...reports.searches.map((s) => s.said),
    ...reports.pages.map((x) => x.today.said),
    ...reports.companies.parts.map((x) => x.said),
    ...reports.companies.rows.map((x) => x.said),
    ...Object.values(p.requests).flatMap((r) => [...r.said, ...r.facts, r.next ?? '', ...story(r.steps)]),
    ...Object.values(p.pages).flatMap((r) => [r.today.said, r.next ?? '', ...story(r.steps)]),
    ...Object.values(p.searches).flatMap((r) => [r.said, ...[...r.found, ...r.possible].map((f) => f.today.said)]),
  ].filter(Boolean)
}
const MONTHS = /\b(January|February|March|April|May \d|June \d|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|today|yesterday|tomorrow)\b/

describe.skipIf(!DATABASE_URL)('every state of the signed-in app', { timeout: 120_000 }, () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev', { env: { BILLING_MODE: 'live', PEOPLE_SEARCH_MODE: 'approve', CUSTOMER_UPDATES: 'on' } })
  })
  afterAll(async () => {
    await h?.close()
  })

  const EXPECT: Partial<Record<Scene['name'], (s: Scene, own: SceneProfile) => void>> = {
    searching: (_s, p) => expect(p.reports.searches[0]).toMatchObject({ status: 'running', sites: 10, waiting: 5, pages: 3 }),
    unsigned: (_s, p) => expect(p.asks.items.map((a) => a.kind)).toEqual(['sign']),
    free_audit: (_s, p) => {
      expect(p.asks.items[0]).toMatchObject({ kind: 'plan', settles: 5 })
      expect(p.asks.items.map((a) => a.kind)).not.toContain('approve_pages')
      expect(p.news.coming).toEqual([])
    },
    first_week: (_s, p) => expect(p.asks.items).toEqual([]),
    ask_first: (_s, p) => expect(p.asks.items.slice(0, 3).map((a) => [a.kind, a.settles])).toEqual([['approve_pages', 4], ['site_needs', 1], ['place', 2]]),
    quiet: (_s, p) => {
      expect(p.news.unread).toBe(0)
      expect(p.asks.items).toEqual([])
    },
    nothing_found: (_s, p) => expect(p.reports.searches[0]!.said).toBe('No site that answered showed you.'),
    // Half an hour lies between the two: around midnight that is another day.
    came_back: (_s, p) => expect(p.news.items.find((i) => i.kind === 'back')).toMatchObject({ title: 'Neighborly Index shows you again.', detail: expect.stringMatching(/^We asked again( the same day)?\.$/) }),
    forms_down: (_s, p) => expect(p.dashboard.agent.trouble).toMatchObject({ what: 'forms', waiting: 2 }),
    letters_held: (_s, p) => expect(p.dashboard.agent.trouble).toMatchObject({ what: 'letters', waiting: 5 }),
    email_bounced: (_s, p) => expect(p.asks.items[0]).toMatchObject({ kind: 'email_bounced', putAway: [] }),
    paused: (_s, p) => {
      expect(p.news.coming.map((c) => c.kind)).not.toContain('search')
      expect(Object.values(p.requests).filter((r) => r.endedAt === null && r.next !== null).map((r) => r.next)).toContain('Nothing goes out while everything is paused.')
      expect(p.asks.items[0]!.effect).toContain('nothing is sent before you start the work again')
    },
    withdrawn: (_s, p) => expect(p.asks.items[0]).toMatchObject({ kind: 'sign', putAway: [] }),
    family: (s) => {
      const june = Object.keys(s.profiles).find((id) => id !== s.own)!
      expect(s.household!.members.find((m) => m.profileId === june)!.pages).toEqual({ up: 2, gone: 1, maybe: 0 })
      expect(s.profiles[june]!.news.items.some((i) => i.title === 'Findalong no longer shows June.')).toBe(true)
      expect(sentences(s.profiles[june]!).filter((t) => /\b(you were|deleted you|shows you|showed you|about you|on you|your (data|ID|name))\b/.test(t))).toEqual([])
    },
    stopped: (s) => {
      const june = Object.keys(s.profiles).find((id) => id !== s.own)!
      expect(s.profiles[june]!.asks.items).toEqual([])
      expect(s.profiles[june]!.information.signed.stoppedAt).not.toBeNull()
    },
  }

  it.each(SCENES)('%s', async (name) => {
    const made = await buildScene(h.deps, name, `nora.${name}@example.com`)
    const s = await captureScene(h.deps, name, made)
    try {
      for (const [id, p] of Object.entries(s.profiles)) {
        const { companies } = p.reports
        // Each company is in one part, and the parts add up.
        expect(companies.parts.reduce((n, x) => n + x.n, 0)).toBe(companies.total)
        expect(companies.rows).toHaveLength(companies.total)
        expect(companies.total).toBe(p.progress.standing.list)
        for (const [part, key] of [['deleted', 'deleted'], ['no_record', 'noRecord'], ['opted_out', 'optedOut'], ['to_write', 'toWrite']] as const) expect(companies.parts.find((x) => x.part === part)?.n ?? 0).toBe(p.progress.standing[key])
        // Home, Reports and the emails say one number for who still has time, also where one of them waits for the person.
        expect(companies.parts.find((x) => x.part === 'in_time')?.n ?? 0).toBe(stillInTime(p.progress.standing))
        expect(companies.written).toBe(p.progress.standing.written)
        // Where the person is asked first, nothing says of today that nobody asked.
        if (p.peopleSearch.mode === 'approve') for (const t of sentences(p)) expect(t).not.toMatch(/did not ask first/)
        // The same pages as the emails count, and gone only with the proof behind it.
        const gone = p.reports.pages.filter((x) => x.today.standing === 'gone')
        expect(gone).toHaveLength(p.progress.standing.pagesGone)
        for (const x of gone) {
          const story = p.pages[x.page.listingId]!
          expect(x.today.at).not.toBeNull()
          expect(story.steps.some((step) => step.what === 'gone' && step.proof?.type === 'page' && step.proof.answer)).toBe(true)
        }
        const member = s.household?.members.find((m) => m.profileId === id)
        if (member) expect(member.pages).toMatchObject({ up: p.progress.standing.pagesUp, gone: p.progress.standing.pagesGone })
        for (const r of Object.values(p.searches)) {
          expect(r.answered + r.noAnswer + r.waiting).toBe(r.sites)
          expect(r.found).toHaveLength(r.pages)
          const named = new Set([...r.found, ...r.possible].map((f) => f.page.siteId))
          expect(named.size + r.nobody.length + r.others.length).toBe(r.answered)
          expect(r.noAnswerBy.reduce((n, g) => n + g.sites.length, 0)).toBe(r.noAnswer)
        }
        for (const r of Object.values(p.requests)) {
          expect(r.steps.map((x) => x.at)).toEqual([...r.steps.map((x) => x.at)].sort((a, b) => a - b))
          if (r.request.standing === 'deleted') expect(r.steps.some((x) => x.reply === 'deleted' && x.proof?.type === 'reply' && x.proof.marks.length === 1)).toBe(true)
        }
        expect(p.news.unread).toBe(p.news.items.filter((i) => i.unread).length)
        expect(new Set(p.news.items.map((i) => i.id)).size).toBe(p.news.items.length)
        for (const i of p.news.items) if (i.kind !== 'letters' && i.kind !== 'search' && i.kind !== 'ours') expect(i.about).toHaveLength(i.n)
        const ranks = p.asks.items.map((a) => a.rank)
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
        expect(ranks.filter((r) => r === 1).length).toBeLessThanOrEqual(2)
        // A thing to add says why from something found, or it is not said at all.
        for (const g of p.information.groups) for (const i of g.items) expect(i.value === null || i.status !== 'missing').toBe(true)

        const all = sentences(p)
        for (const t of all) {
          expect(t).not.toMatch(MONTHS)
          expect(t).not.toMatch(/undefined|\bnull\b|NaN|\[object|\{|\}|\s{2}|\.\.|protected|\bsafe\b|taken care of|guarantee|100 ?%|—/i)
        }
      }
      // Nothing of one person stands in another's.
      const [own, other] = Object.keys(s.profiles)
      if (other) expect(JSON.stringify({ ...s.profiles[own!], information: null, asks: null })).not.toContain(other)
      EXPECT[name]?.(s, s.profiles[s.own]!)
    } finally {
      await made.undo()
    }
    // The account is gone, and with it every row these places keep.
    for (const t of ['news_reads', 'ask_dismissals', 'people_search_sightings', 'people_search_listings', 'messages']) expect([...(await h.deps.db.$client.unsafe(`select count(*)::int as n from ${t} where user_id = any($1)`, [made.profiles]))][0]!.n, t).toBe(0)
  })
})
