// The approaches of the broker playbook: which way each new request to a company takes, how each way did, and the change from
// one to the other (docs/playbook.md "The strategist"). The rules are plain functions in core/approach.ts; this file keeps
// the rows and applies them. Part of the store in playbook.ts, and like it about companies only.

import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { ApproachProposal, planText, type ApproachProposed, type ApproachWhy, type EndedRequest, type PlaybookApproach, type PlaybookEntry, type PlaybookRoute, type PlaybookStudy, type PlaybookValue } from '@sepia/contracts'
import { armOf, courseDays, judge, onePerHousehold, PLAN_SAY, planPossible, planProblem, restDays, routeOf, STUDY_AFTER, STUDY_REST, USUAL_PLAN, type Began, type ApproachEnd, type ApproachPlan, type PlaybookResult, type PlaybookSubject } from '@sepia/core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { playbookApproaches, playbookFacts, playbookOutcomes, playbookStudies, playbookUses } from './schema.ts'

const DAY = 86_400_000
const dayOf = (at: number) => at - (at % DAY)
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Row = typeof playbookApproaches.$inferSelect
type Request = Began & { approach: string | null }

/** What the way to a company is read from. */
const ROUTE_KINDS = ['channel', 'contact_email', 'form_address', 'dead_address'] as const

const SAY: Record<Exclude<ApproachWhy, keyof typeof PLAN_SAY>, string> = {
  learning_off: 'Nothing is learned from cases here.',
  unknown_company: 'There is no such company.',
  not_brokers: 'Only the way to a broker can be tried so far. What to do on a people-search site is chosen case by case.',
  on_trial: 'Another approach is on trial there. One at a time.',
  tried_before: 'That was tried there before and given up, or the owner declined it.',
  no_evidence: 'Name ids that you were shown.',
  bad_reason: 'Write the reason in plain sentences, without addresses, links or long numbers.',
}
const refuse = (why: ApproachWhy): ApproachProposed => ({ ok: false, why, say: why in PLAN_SAY ? PLAN_SAY[why as keyof typeof PLAN_SAY] : SAY[why as keyof typeof SAY] })

export interface ApproachStore {
  /** The way to every broker something is known about, by broker id. Empty with PLAYBOOK=off. */
  routes(): Promise<Map<string, PlaybookRoute>>
  /** A request went out for the first time. `approach`: the one it was drawn for, or null for the usual way. */
  began(ref: string, subject: PlaybookSubject, approach: string | null): Promise<void>
  /** The plan an open request goes by. Null: the usual one, also when its approach was given up since. */
  planOf(ref: string): Promise<ApproachPlan | null>
  /** Companies the strategist has reason to look at, the most changed first. */
  toStudy(limit?: number): Promise<PlaybookSubject[]>
  /** What the strategist is shown. Null: not a company it can do anything about. */
  study(subject: PlaybookSubject): Promise<PlaybookStudy | null>
  studied(subject: PlaybookSubject, said: 'proposed' | 'nothing' | 'failed', reason?: string): Promise<void>
  /** Put an approach on trial. Only what the rules allow, one at a time, and nothing that failed there before. */
  propose(subject: PlaybookSubject, proposal: unknown): Promise<ApproachProposed>
  /** Compare what is on trial or in use with the way before, and keep, drop or go back. Returns what changed. */
  review(subject: PlaybookSubject): Promise<{ id: string; to: 'in_use' | 'returned'; why: string }[]>
  /** The approaches to one company, or all that are on trial or in use. For staff. */
  approaches(subject?: PlaybookSubject): Promise<PlaybookApproach[]>
  /** The owner's word: use it for nearly all from now on, or stop it. It stays declined. */
  decideApproach(id: string, decision: 'approve' | 'decline', by: { who: string }): Promise<PlaybookApproach | null>
}

interface Inside {
  cipher: Cipher
  now: () => number
  on: boolean
  learn: boolean
  /** The register's own ways to a broker. Null: no such company. */
  has(subject: string): { email: boolean; form: boolean } | null
  read(subject: PlaybookSubject): Promise<PlaybookEntry | null>
  locked<T>(subject: string, work: (tx: Tx) => Promise<T>): Promise<T>
  /** The household a request is for, as a keyed hash for this company. Null: there is no such request. */
  witnessOf(ref: string, subject: string): Promise<string | null>
}

/** Households whose requests ended. One of a deleted account stands for itself. */
const households = (of = sql``) => sql`count(distinct coalesce(${of}witness, ${of}id))`

export const requestKey = (cipher: Cipher, ref: string) => cipher.digest(`playbook:request:${ref}`)

export function createApproachStore(db: Db, { cipher, now, on, learn, has, read, locked, witnessOf }: Inside): ApproachStore {
  /** `email` and `form` of the register, with what the playbook knows on top. */
  const ways = (subject: string, r: PlaybookRoute) => {
    const own = has(subject)!
    return { email: own.email || r.email !== null, form: own.form || r.formUrl !== null }
  }

  /** Every request to a company whose first day is known: how it ended, or that it is still open. */
  async function requestsOf(q: Db | Tx, subject: PlaybookSubject): Promise<Request[]> {
    const [uses, ended] = await Promise.all([q.select().from(playbookUses).where(eq(playbookUses.subject, subject)), q.select().from(playbookOutcomes).where(eq(playbookOutcomes.subject, subject))])
    const over = new Set(ended.map((o) => o.requestKey))
    const began = new Map(uses.map((u) => [u.requestKey, u]))
    return [
      ...uses.filter((u) => !over.has(u.requestKey)).map((u): Request => ({ approach: u.approach, day: u.day, who: u.witness, key: u.requestKey, result: null, days: null })),
      ...ended.flatMap((o): Request[] => (o.startedDay === null ? [] : [{ approach: o.approach, day: o.startedDay, who: (o.requestKey && began.get(o.requestKey)?.witness) ?? o.witness, key: o.requestKey ?? o.id, result: o.result, days: o.daysToEnd ?? Math.round((o.day - o.startedDay) / DAY) }])),
    ]
  }

  /** The requests that went by an approach, and those that went the other way since its trial began. */
  function sides(a: Row, rows: readonly Request[], others: readonly Row[]) {
    // Kept by the day only, so the day of the change itself is on neither side.
    const after = (r: Request, at: number) => r.day > dayOf(at)
    // A trial is compared with what is in use, where something is; what is in use, with the usual way.
    const old = a.status === 'trial' ? others.find((x) => x.status === 'in_use') : undefined
    // One in use is judged by what happened since, so that a good trial does not hide that it stopped working.
    const since = a.status === 'in_use' && a.usedAt !== null ? a.usedAt : null
    return { tried: rows.filter((r) => r.approach === a.id && (since === null || after(r, since))), all: rows.filter((r) => r.approach === a.id), before: rows.filter((r) => r.approach === (old?.id ?? null) && after(r, a.createdAt)), old: old?.plan ?? USUAL_PLAN }
  }

  /** For staff: how those that have ended so far went, one per household. What decides is `judge`. */
  const soFar = (rows: readonly Request[]) => armOf(onePerHousehold(rows).filter((r): r is Request & { result: PlaybookResult } => r.result !== null))

  async function shown(q: Db | Tx, rows: Row[]): Promise<PlaybookApproach[]> {
    if (!rows.length) return []
    const subjects = [...new Set(rows.map((r) => r.subject))]
    const [requests, all] = await Promise.all([Promise.all(subjects.map(async (s) => [s, await requestsOf(q, s)] as const)), q.select().from(playbookApproaches).where(inArray(playbookApproaches.subject, subjects))])
    const bySubject = new Map(requests)
    return rows.map((r) => {
      const { all: tried, before } = sides(r, bySubject.get(r.subject)!, all.filter((a) => a.subject === r.subject))
      const { who: _who, ...a } = r
      return { ...a, says: planText(r.plan), tried: soFar(tried), before: soFar(before) }
    })
  }

  const end = (tx: Tx, id: string, why: ApproachEnd) => tx.update(playbookApproaches).set({ status: why === 'declined' || why === 'replaced' ? why : 'returned', ended: why, endedAt: now() }).where(eq(playbookApproaches.id, id))
  /** In the place of the one in use, if there is one. */
  async function take(tx: Tx, a: Row, set: Partial<Row>) {
    const [old] = await tx.select().from(playbookApproaches).where(and(eq(playbookApproaches.subject, a.subject), eq(playbookApproaches.status, 'in_use')))
    if (old && old.id !== a.id) await end(tx, old.id, 'replaced')
    await tx.update(playbookApproaches).set({ status: 'in_use', usedAt: now(), endedAt: null, ended: null, ...set }).where(eq(playbookApproaches.id, a.id))
  }

  async function routesOf(only?: PlaybookSubject): Promise<Map<string, PlaybookRoute>> {
    const of = only ? sql`= ${only}` : sql`like 'broker:%'`
    const [facts, outcomes, active] = await Promise.all([
      db.select().from(playbookFacts).where(and(sql`${playbookFacts.subject} ${of}`, eq(playbookFacts.standing, 'trusted'), inArray(playbookFacts.kind, [...ROUTE_KINDS]))),
      db.select({ subject: playbookOutcomes.subject, result: playbookOutcomes.result, channel: playbookOutcomes.channel, day: playbookOutcomes.day, who: playbookOutcomes.witness, key: playbookOutcomes.id }).from(playbookOutcomes).where(sql`${playbookOutcomes.subject} ${of}`),
      db.select().from(playbookApproaches).where(and(sql`${playbookApproaches.subject} ${of}`, inArray(playbookApproaches.status, ['trial', 'in_use']))),
    ])
    // The order of `read`: what staff said, then what was shown last.
    facts.sort((a, b) => Number(b.decided === 'trusted') - Number(a.decided === 'trusted') || b.lastSeenAt - a.lastSeenAt || b.customers - a.customers || (a.id < b.id ? -1 : 1))
    const group = <T extends { subject: string }>(rows: T[]) => rows.reduce((m, r) => (m.get(r.subject)?.push(r) ?? m.set(r.subject, [r]), m), new Map<string, T[]>())
    const [f, o, a] = [group(facts), group(outcomes), group(active)]
    return new Map([...new Set([...f.keys(), ...o.keys(), ...a.keys()])].map((subject) => [
      subject.slice(7),
      { ...routeOf((f.get(subject) ?? []).map((x) => ({ kind: x.kind, value: x.value as PlaybookValue as Record<string, unknown> })), ...(['email', 'form'] as const).map((way) => onePerHousehold((o.get(subject) ?? []).filter((x) => x.channel === way)).map((x) => x.result as PlaybookResult))), active: (a.get(subject) ?? []).map((x) => ({ id: x.id, plan: x.plan, status: x.status as 'trial' | 'in_use' })) },
    ]))
  }
  const NOTHING: PlaybookRoute = { email: null, emailDead: false, formUrl: null, emailWorks: null, formWorks: null, emailPoor: false, formPoor: false, active: [] }

  return {
    routes: async () => (on ? routesOf() : new Map()),

    async began(ref, subject, approach) {
      if (!on || !learn || !subject.startsWith('broker:')) return
      await db.insert(playbookUses).values({ requestKey: requestKey(cipher, ref), subject, approach, day: dayOf(now()), witness: await witnessOf(ref, subject) }).onConflictDoNothing()
    },

    async planOf(ref) {
      if (!on) return null
      const [row] = await db.select({ plan: playbookApproaches.plan }).from(playbookUses).innerJoin(playbookApproaches, eq(playbookApproaches.id, playbookUses.approach)).where(and(eq(playbookUses.requestKey, requestKey(cipher, ref)), inArray(playbookApproaches.status, ['trial', 'in_use'])))
      return row?.plan ?? null
    },

    async toStudy(limit = 10) {
      if (!on || !learn) return []
      const rows = await db.execute<{ subject: PlaybookSubject }>(sql`
        select o.subject from playbook_outcomes o left join playbook_studies s on s.subject = o.subject
        where o.subject like 'broker:%' and (s.at is null or s.at <= ${now() - STUDY_REST})
          and not exists (select 1 from playbook_approaches a where a.subject = o.subject and a.status = 'trial')
        group by o.subject, s.outcomes having ${households(sql`o.`)} - coalesce(s.outcomes, 0) >= ${STUDY_AFTER}
        order by ${households(sql`o.`)} - coalesce(s.outcomes, 0) desc, o.subject limit ${limit}`)
      return rows.map((r) => r.subject).filter((s) => has(s))
    },

    async study(subject) {
      const entry = on && subject.startsWith('broker:') && has(subject) ? await read(subject) : null
      if (!entry) return null
      const [route, rows, all] = await Promise.all([routesOf(subject), db.select().from(playbookOutcomes).where(eq(playbookOutcomes.subject, subject)).orderBy(desc(playbookOutcomes.day), playbookOutcomes.id), db.select().from(playbookApproaches).where(eq(playbookApproaches.subject, subject)).orderBy(desc(playbookApproaches.createdAt))])
      // The latest of each household: ten people of one family are not ten answers.
      const seen = new Set<string>()
      const each = rows.filter((o) => o.witness === null || (!seen.has(o.witness) && seen.add(o.witness))).slice(0, 60)
      return {
        entry,
        route: route.get(subject.slice(7)) ?? NOTHING,
        ended: each.map((o): EndedRequest => ({ id: o.id, channel: o.channel, letter: o.letter, result: o.result, daysToAnswer: o.daysToAnswer, daysToEnd: o.daysToEnd, approach: o.approach })),
        approaches: await shown(db, all),
      }
    },

    async studied(subject, said, reason) {
      const [count] = await db.select({ n: sql<number>`${households()}::int` }).from(playbookOutcomes).where(eq(playbookOutcomes.subject, subject))
      const row = { at: now(), outcomes: count!.n, said, reason: reason?.slice(0, 400) ?? null }
      await db.insert(playbookStudies).values({ subject, ...row }).onConflictDoUpdate({ target: playbookStudies.subject, set: row })
    },

    async propose(subject, raw) {
      if (!on || !learn) return refuse('learning_off')
      const parsed = ApproachProposal.safeParse(raw)
      if (!parsed.success) return refuse(parsed.error.issues.some((i) => i.path[0] === 'reason') ? 'bad_reason' : parsed.error.issues.some((i) => i.path[0] === 'evidence') ? 'no_evidence' : 'bad_plan')
      const { plan, reason, evidence } = parsed.data
      if (!subject.startsWith('broker:')) return refuse('not_brokers')
      if (!has(subject)) return refuse('unknown_company')
      if (/@|https?:|www\.|\d{5,}|[\u0000-\u001f<>]/i.test(reason)) return refuse('bad_reason')
      return locked(subject, async (tx) => {
        const route = (await routesOf(subject)).get(subject.slice(7)) ?? NOTHING
        const mine = await tx.select().from(playbookApproaches).where(eq(playbookApproaches.subject, subject))
        const why = planProblem(plan, route, ways(subject, route), mine.find((a) => a.status === 'in_use')?.plan)
        if (why) return refuse(why)
        if (mine.some((a) => a.status === 'trial')) return refuse('on_trial')
        const same = (a: Row) => a.plan.first === plan.first && a.plan.sayWhenStalled === plan.sayWhenStalled && a.plan.waitDays === plan.waitDays
        // A company can change: what was no better a year ago may be tried again, and sooner what few had tried. What the owner declined may not.
        const began = await requestsOf(tx, subject)
        const tried = (a: Row) => onePerHousehold(began.filter((r) => r.approach === a.id && r.result !== null)).length
        if (mine.some((a) => same(a) && (a.status === 'declined' || (a.endedAt ?? 0) > now() - restDays(a.ended, tried(a)) * DAY))) return refuse('tried_before')
        const ids = [...new Set(evidence)]
        const [facts, outcomes] = await Promise.all([tx.select({ id: playbookFacts.id }).from(playbookFacts).where(and(eq(playbookFacts.subject, subject), inArray(playbookFacts.id, ids))), tx.select({ id: playbookOutcomes.id }).from(playbookOutcomes).where(and(eq(playbookOutcomes.subject, subject), inArray(playbookOutcomes.id, ids)))])
        const real = new Set([...facts, ...outcomes].map((r) => r.id))
        // An id that does not exist means that the reason was made up in part.
        if (!outcomes.length || real.size !== ids.length) return refuse('no_evidence')
        const id = `pba_${randomUUID()}`
        await tx.insert(playbookApproaches).values({ id, subject, plan, status: 'trial', reason, evidence: ids, createdAt: now() })
        return { ok: true, id }
      })
    },

    async review(subject) {
      if (!on) return []
      return locked(subject, async (tx) => {
        const moved: Awaited<ReturnType<ApproachStore['review']>> = []
        const mine = await tx.select().from(playbookApproaches).where(and(eq(playbookApproaches.subject, subject), inArray(playbookApproaches.status, ['trial', 'in_use'])))
        if (!mine.length) return moved
        const route = (await routesOf(subject)).get(subject.slice(7)) ?? NOTHING
        // One that cannot be used any more would otherwise stay for a year and keep every other away.
        for (const a of mine.filter((a) => has(subject) && planPossible(a.plan, route, ways(subject, route)))) {
          await end(tx, a.id, 'not_possible')
          moved.push({ id: a.id, to: 'returned', why: 'not_possible' })
        }
        if (moved.length) return moved
        const rows = await requestsOf(tx, subject)
        // What is in use first: a trial is compared with it.
        for (const a of mine.sort((x) => (x.status === 'in_use' ? -1 : 1))) {
          const { tried, before, old } = sides(a, rows, mine)
          const v = judge(a.status as 'trial' | 'in_use', tried, before, { now: now(), age: now() - a.createdAt, course: courseDays(a.plan, old) })
          if (!v) continue
          if (v.to === 'in_use') await take(tx, a, {})
          else await end(tx, a.id, v.why as ApproachEnd)
          moved.push({ id: a.id, ...v })
          // One move at a time: the other side of the comparison has just changed.
          break
        }
        return moved
      })
    },

    async approaches(subject) {
      if (!on) return []
      return shown(db, await db.select().from(playbookApproaches).where(subject ? eq(playbookApproaches.subject, subject) : inArray(playbookApproaches.status, ['trial', 'in_use'])).orderBy(desc(playbookApproaches.createdAt)))
    },

    async decideApproach(id, decision, by) {
      const [found] = on ? await db.select().from(playbookApproaches).where(eq(playbookApproaches.id, id)) : []
      if (!found) return null
      return locked(found.subject, async (tx) => {
        const who = cipher.encrypt(by.who.slice(0, 200))
        const [a] = await tx.select().from(playbookApproaches).where(eq(playbookApproaches.id, id))
        if (decision === 'approve') await take(tx, a!, { approved: true, who })
        else await tx.update(playbookApproaches).set({ status: 'declined', ended: 'declined', endedAt: now(), who }).where(eq(playbookApproaches.id, id))
        return (await shown(tx, await tx.select().from(playbookApproaches).where(eq(playbookApproaches.id, id))))[0]!
      })
    },
  }
}
