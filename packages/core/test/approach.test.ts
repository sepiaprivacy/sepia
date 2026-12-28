import { describe, expect, it } from 'vitest'
import { approachFor, armOf, courseDays, DAY, judge, letter, LETTER_VOICE, newRequest, onePerHousehold, planPossible, planProblem, restDays, routeOf, SAY_LINES, TRIAL_SHARE, USUAL_PLAN, usualChannel, type ApproachPlan, type Began, type LetterKind, type PlaybookResult, type Route } from '../src/index.ts'

const fact = (kind: string, value: Record<string, unknown>) => ({ kind, value }) as Parameters<typeof routeOf>[0][number]
const BOTH = { email: true, form: true }
const plan = (p: Partial<ApproachPlan>): ApproachPlan => ({ ...USUAL_PLAN, ...p })
const many = (n: number, result: PlaybookResult, days: number | null = null) => Array.from({ length: n }, () => ({ result, days }))

describe('the way to a company', () => {
  it('is a letter wherever an address takes mail and nothing shows that letters get nowhere', () => {
    expect(usualChannel(routeOf([]), BOTH)).toBe('email')
    expect(usualChannel(routeOf([fact('preferred_channel', { channel: 'form' })]), BOTH), 'that it would like its form is no reason').toBe('email')
    expect(usualChannel(routeOf([fact('channel', { channel: 'form', works: true })]), BOTH)).toBe('email')
    expect(usualChannel(routeOf([], Array(9).fill('silent')), BOTH), 'silence alone changes nothing').toBe('email')
  })
  it('is the form where letters are known to fail or the mailbox is dead, and a letter all the same when the form fails too', () => {
    const no = fact('channel', { channel: 'email', works: false })
    expect(usualChannel(routeOf([no]), BOTH)).toBe('form')
    expect(usualChannel(routeOf([no]), { email: true, form: false })).toBe('email')
    expect(usualChannel(routeOf([no, fact('channel', { channel: 'form', works: false })]), BOTH)).toBe('email')
    const dead = routeOf([fact('contact_email', { email: 'a@x.example' }), fact('dead_address', { address: 'a@x.example' })])
    expect(dead).toMatchObject({ email: null, emailDead: true })
    expect(usualChannel(dead, BOTH)).toBe('form')
    const moved = routeOf([fact('contact_email', { email: 'a@x.example' }), fact('contact_email', { email: 'b@x.example' }), fact('dead_address', { address: 'a@x.example' })])
    expect(moved).toMatchObject({ email: 'b@x.example', emailDead: false })
  })
})

describe('what may be tried', () => {
  const r: Route = routeOf([])
  it('never the form first where letters work, and nothing that is not possible', () => {
    expect(planProblem(plan({ first: 'form' }), r, BOTH)).toBe('email_works')
    expect(planProblem(plan({ first: 'form' }), routeOf([], ['silent', 'silent', 'silent', 'refused', 'silent']), BOTH)).toBeNull()
    expect(planProblem(plan({ first: 'form' }), routeOf([], ['silent', 'silent', 'silent', 'refused']), BOTH), 'four say nothing').toBe('email_works')
    expect(planProblem(plan({ first: 'form', waitDays: 3 }), r, { email: true, form: false })).toBe('no_form')
    expect(planProblem(plan({ first: 'email' }), routeOf([fact('channel', { channel: 'email', works: false })]), BOTH)).toBe('no_address')
    const turnedAway = [fact('channel', { channel: 'email', works: false })]
    const byForm = routeOf(turnedAway, [], ['silent', 'silent', 'stuck', 'refused', 'silent'])
    expect(byForm).toMatchObject({ formPoor: true, emailPoor: false })
    expect(planProblem(plan({ first: 'email' }), byForm, BOTH), 'its form leads nowhere either: the letter may be tried again').toBeNull()
    expect(planProblem(plan({ first: 'email' }), { ...byForm, emailDead: true }, BOTH), 'not to a dead mailbox').toBe('no_address')
    expect(planProblem(plan({ waitDays: 31 }), r, BOTH)).toBe('bad_plan')
    expect(planProblem(plan({ waitDays: -1 }), r, BOTH), 'never sooner than the law allows').toBe('bad_plan')
    expect(planProblem(plan({}), r, BOTH)).toBe('as_usual')
    expect(planProblem(plan({ first: 'email' }), r, BOTH), 'the same in other words').toBe('as_usual')
    expect(planProblem(plan({ sayWhenStalled: 'opt_out_now' }), r, BOTH)).toBeNull()
  })
  it('a trial gets a small share, the same requests every time, and none once it is not possible', () => {
    const trial = [{ id: 'pba_1', status: 'trial' as const, plan: plan({ first: 'form' }) }]
    const refs = Array.from({ length: 4000 }, (_, i) => `req-${i.toString(16).padStart(16, '0')}`)
    const drawn = refs.filter((x) => approachFor(trial, x, r, BOTH))
    expect(drawn.length / refs.length).toBeGreaterThan(TRIAL_SHARE - 0.03)
    expect(drawn.length / refs.length).toBeLessThan(TRIAL_SHARE + 0.03)
    expect(refs.filter((x) => approachFor(trial, x, r, BOTH))).toEqual(drawn)
    expect(refs.some((x) => approachFor(trial, x, routeOf([fact('channel', { channel: 'form', works: false })]), BOTH))).toBe(false)
    expect(planPossible(plan({ first: 'form' }), r, BOTH)).toBeNull()
    const used = refs.filter((x) => approachFor([{ ...trial[0]!, status: 'in_use' }], x, r, BOTH)).length / refs.length
    expect(used).toBeGreaterThan(0.86)
    expect(used).toBeLessThan(0.94)
  })
})

describe('whether it helped', () => {
  const NOW = 1000 * DAY
  let n = 0
  const began = (count: number, result: PlaybookResult | null, o: { days?: number | null; ago?: number; who?: string } = {}): Began[] =>
    Array.from({ length: count }, () => ({ result, days: o.days === undefined ? 40 : o.days, day: NOW - (o.ago ?? 200) * DAY, who: o.who ?? `w${++n}`, key: `k${String(++n).padStart(6, '0')}` }))
  const course = courseDays(USUAL_PLAN)
  const verdict = (status: 'trial' | 'in_use', tried: Began[], before: Began[], age = 300 * DAY) => judge(status, tried, before, { now: NOW, age, course })

  it('looks at ten households at the earliest: keeps what does clearly better, stops what does clearly worse', () => {
    expect(verdict('trial', began(9, 'silent'), began(40, 'deleted'))).toBeNull()
    expect(verdict('trial', began(10, 'silent'), began(40, 'deleted'))).toEqual({ to: 'returned', why: 'worse' })
    expect(verdict('trial', began(9, 'deleted'), began(40, 'silent'))).toBeNull()
    expect(verdict('trial', began(10, 'deleted'), began(40, 'silent'))).toEqual({ to: 'in_use', why: 'better' })
    const half = () => [...began(5, 'deleted'), ...began(5, 'silent')]
    expect(verdict('trial', half(), half())).toBeNull()
  })
  it('counts a request only when the slower plan has run its full course, and one still open then as not successful', () => {
    expect(courseDays({ ...USUAL_PLAN, waitDays: 30 })).toBe(course + 30)
    // Good ends come first, silent ones later: the young ones say nothing yet.
    expect(verdict('trial', began(30, 'deleted', { ago: course - 1 }), began(90, 'silent', { ago: course - 1 }))).toBeNull()
    expect(verdict('trial', began(10, null, { days: null }), began(40, 'deleted'))).toEqual({ to: 'returned', why: 'worse' })
    expect(verdict('trial', began(10, 'deleted', { days: course + 1 }), began(40, 'deleted')), 'too late counts as no').toEqual({ to: 'returned', why: 'worse' })
  })
  it('a household counts once on each side', () => {
    expect(verdict('trial', began(12, 'silent', { who: 'family' }), began(40, 'deleted'))).toBeNull()
    expect(onePerHousehold([...began(4, 'silent', { who: 'family' }), ...began(2, 'silent')])).toHaveLength(3)
    expect(onePerHousehold(began(3, 'silent').map((r) => ({ ...r, who: null })))).toHaveLength(3)
  })
  it('no difference after forty is no reason to change, unless it is clearly faster', () => {
    const spread = (count: number, from: number) => Array.from({ length: count }, (_, i) => began(1, 'deleted', { days: from + (i % 10) })[0]!)
    expect(verdict('trial', spread(40, 40), spread(160, 40))).toEqual({ to: 'returned', why: 'no_better' })
    expect(verdict('trial', spread(40, 20), spread(160, 40))).toEqual({ to: 'in_use', why: 'faster' })
    expect(verdict('trial', spread(39, 20), spread(160, 40))).toBeNull()
    expect(verdict('trial', [], [], 366 * DAY)).toEqual({ to: 'returned', why: 'too_long' })
  })
  it('one in use goes back when a block of twenty does worse, and is left alone otherwise', () => {
    expect(verdict('in_use', began(20, 'silent'), began(12, 'deleted'))).toEqual({ to: 'returned', why: 'worse' })
    expect(verdict('in_use', began(19, 'silent'), began(12, 'deleted'))).toBeNull()
    expect(verdict('in_use', began(40, 'deleted'), began(10, 'deleted'), 900 * DAY)).toBeNull()
    // It did well for long and stopped working: the last twenty tell.
    expect(verdict('in_use', [...began(60, 'deleted', { ago: 300 }), ...began(20, 'silent', { ago: course + 5 })], began(12, 'deleted'))).toMatchObject({ why: 'worse' })
  })
  it('"not a broker" says nothing about how we asked; an opt-out is half', () => {
    expect(armOf([...many(3, 'not_a_broker'), ...many(2, 'opted_out', 9)])).toEqual({ n: 2, points: 1, days: 9 })
  })
  it('one that was given up rests a year, sooner when few had tried it, not at all when it was only impossible', () => {
    expect([restDays('worse', 40), restDays('worse', 10), restDays('too_long', 3), restDays('not_possible', 40)]).toEqual([365, 120, 120, 0])
  })

  /** A made-up company over a year: one in five requests tries the new way. Looked at every third day, as often as anything could end. */
  function trials(o: { tried: number; usual: number; waitDays?: number; perDay: number; runs: number; seed: number }) {
    let x = o.seed
    const random = () => {
      x = (x + 0x6d2b79f5) | 0
      let t = Math.imul(x ^ (x >>> 15), 1 | x)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
    }
    const wait = o.waitDays ?? 0
    const full = courseDays({ ...USUAL_PLAN, waitDays: wait })
    const ends: Record<string, number> = {}
    for (let run = 0; run < o.runs; run++) {
      const all: (Began & { mine: boolean; over: number })[] = []
      for (let day = 0, i = 0; day < 365; day++)
        for (let k = random() < o.perDay % 1 ? Math.ceil(o.perDay) : Math.floor(o.perDay); k > 0; k--) {
          const mine = random() < TRIAL_SHARE
          const good = random() < (mine ? o.tried : o.usual)
          const days = good ? 2 + Math.floor(random() * 50) : 70 + (mine ? wait : 0)
          all.push({ mine, day, over: day + days, result: good ? 'deleted' : 'silent', days, who: `h${i}`, key: `k${String(i++).padStart(5, '0')}` })
        }
      let end = 'open'
      for (let day = full; day <= 368 && end === 'open'; day += 3) {
        const seen = all.filter((r) => r.day <= day).map((r) => (r.over <= day ? r : { ...r, result: null, days: null }))
        const v = judge('trial', seen.filter((r) => r.mine), seen.filter((r) => !r.mine), { now: day * DAY, age: day * DAY, course: full })
        if (v) end = v.why
      }
      ends[end] = (ends[end] ?? 0) + 1
    }
    const share = (...why: string[]) => why.reduce((sum, w) => sum + (ends[w] ?? 0), 0) / o.runs
    return { kept: share('better', 'faster'), worse: share('worse') }
  }
  it('an approach that changes nothing is hardly ever kept, also when it makes silent ones end later', { timeout: 60_000 }, () => {
    for (const rate of [0.3, 0.4, 0.5, 0.8]) for (const waitDays of [0, 30]) for (const perDay of [1, 2]) {
      const r = trials({ tried: rate, usual: rate, waitDays, perDay, runs: 400, seed: 7 })
      if (process.env.TRIAL_TABLE) console.log({ rate, waitDays, perDay, ...r })
      expect(r.kept, `kept at ${rate}, ${waitDays} days, ${perDay} a day`).toBeLessThan(0.05)
      expect(r.worse, `given up as worse at ${rate}`).toBeLessThan(0.12)
    }
  })
  it('one that truly helps is mostly kept where there are enough requests, and one that harms is mostly stopped', { timeout: 60_000 }, () => {
    const [good, bad] = [trials({ tried: 0.7, usual: 0.4, perDay: 2, runs: 300, seed: 11 }), trials({ tried: 0.3, usual: 0.6, perDay: 2, runs: 300, seed: 13 })]
    if (process.env.TRIAL_TABLE) console.log({ good, bad })
    expect(good.kept).toBeGreaterThan(0.7)
    expect(good.worse).toBeLessThan(0.02)
    expect(bad.kept).toBeLessThan(0.01)
    expect(bad.worse).toBeGreaterThan(0.7)
  })
})

describe('one more sentence for a company that stalls', () => {
  const profile = { legalName: 'Orla Quillby', replyTo: 'orla@mail.example', knownEmails: [], jurisdiction: 'us-ca' as const }
  const broker = { id: 'x', name: 'Example Data', domains: ['x.example'], sources: [], email: 'privacy@x.example' }
  const now = Date.UTC(2026, 11, 28)
  const body = (kind: LetterKind, say?: (typeof SAY_LINES)[number], jurisdiction: 'us-ca' | 'us-other' = 'us-ca') => letter({ kind, profile: { ...profile, jurisdiction }, broker, request: { ...newRequest('req-1', 'x', jurisdiction), sentAt: now - 50 * 86_400_000 }, now, ...(say ? { say } : {}) }).body
  it('stands in a reminder and a final notice only, claims nothing, and leaves the rest word for word', () => {
    expect(LETTER_VOICE).toBe('consumer')
    for (const say of SAY_LINES) {
      expect(body('request', say), 'the person approved the first letter as it is').toBe(body('request'))
      for (const [kind, law] of [['reminder', 'us-ca'], ['final_notice', 'us-ca'], ['reminder', 'us-other']] as const) {
        const [plain, more] = [body(kind, undefined, law).split('\n'), body(kind, say, law).split('\n')]
        const added = more.filter((l) => !plain.includes(l))
        expect(added).toHaveLength(1)
        expect(more.filter((l) => l !== added[0]).filter(Boolean)).toEqual(plain.filter(Boolean))
        expect(added[0]).not.toMatch(/must|law|section|§|deadline|illegal|required/i)
        expect(added[0]).toMatch(/please/)
      }
    }
  })
})
