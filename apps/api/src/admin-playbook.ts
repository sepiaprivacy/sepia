// The playbook in the admin panel (docs/admin.md "Playbook"). It reads what the store has, and hands the owner's word to the same gate
// everything else goes through (packages/db/src/playbook.ts): staff may decide what counts, and still store nothing about a person.

import { waitsForOwner, type AdminPlaybook, type AdminPlaybookCompany, type AdminPlaybookDecideInput, type PlaybookGlance } from '@sepia/contracts'
import { playbookCompany, playbookSubjects, relatedSubject } from '@sepia/broker-data/playbook'
import { PLAYBOOK_SUBJECT, type PlaybookSubject } from '@sepia/core'
import { isSiteKey } from './admin-sites.ts'
import type { Deps } from './wiring.ts'

const MANY = 100
type Has = Pick<Deps, 'env' | 'playbook'>

export const companyName = (key: string): string | null => playbookCompany(key)?.name ?? null
export const isCompanyKey = (key: string): key is PlaybookSubject => PLAYBOOK_SUBJECT.test(key) && !!playbookCompany(key)

export async function adminPlaybook({ env, playbook }: Has): Promise<AdminPlaybook> {
  const { on, learn } = env.playbook
  if (!on) return { on, learning: false, companies: [], waiting: [], waitingTotal: 0, approaches: [], forms: 0, old: [] }
  // More than are shown: those that need nobody are among them.
  const [known, waitingTotal, attention, approaches, recipes] = await Promise.all([playbook.companies(), playbook.waiting(), playbook.attention(2000), playbook.approaches(), playbook.recipes()])
  const there = new Set(known.map((c) => c.subject))
  const nothing = (subject: PlaybookSubject): PlaybookGlance => ({ subject, name: companyName(subject)!, reach: false, outcomes: null, wantsForm: false, weak: null })
  const named = <T extends { subject: PlaybookSubject }>(rows: readonly T[]) => rows.flatMap((r) => {
    const name = companyName(r.subject)
    return name ? [{ ...r, name }] : []
  })
  return {
    on,
    learning: learn,
    companies: [...known, ...playbookSubjects().filter((s) => !there.has(s)).map(nothing)].sort((a, b) => a.name.localeCompare(b.name, 'en') || (a.subject < b.subject ? -1 : 1)),
    // Where letters go matters more than a note.
    waiting: named(attention.proposed.filter(waitsForOwner).sort((a, b) => Number(b.kind === 'contact_email') - Number(a.kind === 'contact_email'))).slice(0, MANY),
    waitingTotal,
    approaches: named(approaches),
    forms: recipes.length,
    old: attention.due.slice(0, MANY).map(({ id, subject, kind, value, page, lastSeenAt }) => ({ id, subject, kind, value, page, lastSeenAt })),
  }
}

/** null: nobody knows such a company, or PLAYBOOK=off. */
export async function adminPlaybookCompany({ env, playbook }: Has, key: string): Promise<AdminPlaybookCompany | null> {
  if (!isCompanyKey(key)) return null
  const [entry, approaches, recipes, history] = await Promise.all([playbook.readAll(key), playbook.approaches(key), playbook.recipes(key), playbook.history(key, MANY)])
  if (!entry) return null
  const other = relatedSubject(key)
  return { key, name: entry.name, learning: env.playbook.learn, entry, approaches, recipes, history, related: other && { key: other, name: companyName(other) ?? other }, site: isSiteKey(key) }
}

/**
 * The owner's word about one thing on this company's page. `confirm`: it would change where letters go, and was not meant for
 * sure. `not_found` also for something that belongs to another company.
 */
export async function decidePlaybook({ playbook }: Has, key: PlaybookSubject, input: AdminPlaybookDecideInput, who: string): Promise<'done' | 'not_found' | 'confirm'> {
  const { id, decision } = input
  const by = { who }
  if (id.startsWith('pba_')) return (await playbook.approaches(key)).some((a) => a.id === id) && (await playbook.decideApproach(id, decision, by)) ? 'done' : 'not_found'
  if (id.startsWith('pbr_')) return (await playbook.recipes(key)).some((r) => r.id === id) && (await playbook.decideRecipe(id, decision, by)) ? 'done' : 'not_found'
  const fact = (await playbook.readAll(key))?.facts.find((f) => f.id === id)
  if (!fact) return 'not_found'
  if (fact.kind === 'contact_email' && decision === 'approve' && !input.confirm) return 'confirm'
  return (await playbook.decide(id, decision, by)) ? 'done' : 'not_found'
}
