// The broker playbook over all companies at once, for the people who run the service (docs/admin.md "Playbook"). Counts and
// fixed words only. Part of the store in playbook.ts; it only reads.

import { and, eq, inArray, or, sql } from 'drizzle-orm'
import type { PlaybookGlance, PlaybookTally, PlaybookValue } from '@sepia/contracts'
import { armOf, median, onePerHousehold, POOR_AFTER, POOR_BELOW, WAITS_FOR_STAFF, type PlaybookResult, type PlaybookSubject } from '@sepia/core'
import type { Db } from './client.ts'
import { playbookFacts, playbookOutcomes } from './schema.ts'

export interface OverviewStore {
  /** Every company something is known about, with how requests to it ended. */
  companies(): Promise<PlaybookGlance[]>
  /** Facts that count only once staff say so. */
  waiting(): Promise<number>
}

type Ended = Pick<typeof playbookOutcomes.$inferSelect, 'result' | 'proven' | 'daysToAnswer' | 'daysToEnd'>

/** How some ended requests went. */
export function tallyOf(rows: readonly Ended[]): PlaybookTally {
  const results: PlaybookTally['results'] = {}
  for (const r of rows) results[r.result] = (results[r.result] ?? 0) + 1
  const days = (of: (r: Ended) => number | null) => {
    const known = rows.map(of).filter((d): d is number => d !== null)
    return known.length < 2 ? null : median(known)
  }
  return { total: rows.length, results, proven: rows.filter((r) => r.proven).length, daysToAnswer: days((r) => r.daysToAnswer), daysToEnd: days((r) => r.daysToEnd) }
}

const bySubject = <T extends { subject: PlaybookSubject }>(rows: readonly T[]) => rows.reduce((m, r) => (m.get(r.subject)?.push(r) ?? m.set(r.subject, [r]), m), new Map<PlaybookSubject, T[]>())

export function createOverviewStore(db: Db, { on, name }: { on: boolean; name: (subject: string) => string | undefined }): OverviewStore {
  return {
    async companies() {
      if (!on) return []
      const [facts, ended] = await Promise.all([
        db.select({ subject: playbookFacts.subject, kind: playbookFacts.kind, value: playbookFacts.value, standing: playbookFacts.standing }).from(playbookFacts).where(inArray(playbookFacts.standing, ['trusted', 'doubtful'])),
        db.select({ subject: playbookOutcomes.subject, channel: playbookOutcomes.channel, result: playbookOutcomes.result, proven: playbookOutcomes.proven, daysToAnswer: playbookOutcomes.daysToAnswer, daysToEnd: playbookOutcomes.daysToEnd, day: playbookOutcomes.day, who: playbookOutcomes.witness, key: playbookOutcomes.id }).from(playbookOutcomes),
      ])
      const [known, done] = [bySubject(facts), bySubject(ended)]
      return [...new Set([...known.keys(), ...done.keys()])].flatMap((subject): PlaybookGlance[] => {
        const called = name(subject)
        // One that left the register is shown nowhere.
        if (!called) return []
        const trusted = (known.get(subject) ?? []).filter((f) => f.standing === 'trusted')
        const values = <K extends 'contact_email' | 'form_address' | 'privacy_page' | 'dead_address' | 'preferred_channel' | 'channel'>(kind: K) => trusted.filter((f) => f.kind === kind).map((f) => f.value as PlaybookValue<K>)
        const dead = new Set(values('dead_address').map((v) => v.address))
        const mailboxes = values('contact_email').map((v) => v.email)
        const rows = done.get(subject) ?? []
        const arm = armOf(onePerHousehold(rows).map((r) => ({ result: r.result as PlaybookResult, days: null })))
        const way = (channel: 'email' | 'form') => rows.filter((r) => r.channel === channel).length
        const mailbox = mailboxes.some((m) => !dead.has(m))
        const form = [...values('form_address'), ...values('privacy_page')].some((v) => !dead.has(v.url))
        return [{
          subject,
          name: called,
          reach: mailbox || form,
          outcomes: rows.length ? { ...tallyOf(rows), by: way('email') >= way('form') ? 'email' : 'form' } : null,
          wantsForm: values('preferred_channel')[0]?.channel === 'form' || values('channel').some((c) => c.channel === 'email' && !c.works),
          weak: mailboxes.length > 0 && !mailbox && !form ? 'no_way' : (known.get(subject) ?? []).some((f) => f.standing === 'doubtful') ? 'doubt' : arm.n >= POOR_AFTER && arm.points / arm.n < POOR_BELOW ? 'poor' : null,
        }]
      })
    },
    async waiting() {
      if (!on) return 0
      const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(playbookFacts).where(and(eq(playbookFacts.standing, 'proposed'), or(inArray(playbookFacts.kind, [...WAITS_FOR_STAFF]), eq(playbookFacts.customers, 0))))
      return row!.n
    },
  }
}
