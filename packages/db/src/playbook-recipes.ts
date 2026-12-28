// Ways through a form, learned from one run and used for the next person (docs/playbook.md "Forms learned once"). Part of the store in
// playbook.ts and held to its gate: a recipe comes in only with a stored form run of a customer's case that is proven to have gone
// through at that address, and is compared with everything we know of the household. The browser service has checked it before.

import { createHash, randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, or } from 'drizzle-orm'
import { FormRecipe, recipeSays, type FillResult, type KnownRecipe, type PlaybookEvidence, type PlaybookRecipe } from '@sepia/contracts'
import { afterRun, cleanAddress, formProvider, namesPerson, RECIPE_FAILURES, recipeNames, recipeProblem, RECIPES_PER_FORM, recipeTexts, type PlaybookCompany, type PlaybookKind, type PlaybookSubject } from '@sepia/core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { formRuns, peopleSearchOptOuts, playbookHistory, playbookRecipes } from './schema.ts'

const DAY = 86_400_000
const dayOf = (at: number) => at - (at % DAY)
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type Row = typeof playbookRecipes.$inferSelect

/** Ways of other companies' forms at the same provider that are sent along. Looked at together, so more cost no time. */
const SHARED = 3

export interface RecipeStore {
  /** The ways known through the form at this address, the best first, and what the company is called. Nothing with PLAYBOOK=off. */
  recipesFor(subject: PlaybookSubject, url: string): Promise<{ recipes: KnownRecipe[]; company: string[] }>
  /** A form run was recorded: count how the recipes sent along did, and keep the new way if it left one. Returns the id of a new one. */
  ranForm(profileId: string, subject: PlaybookSubject, evidence: PlaybookEvidence & { from: 'form' }, run: { url: string; result: Pick<FillResult, 'outcome' | 'recipe' | 'recipeRuns'> }): Promise<string | null>
  /** For staff: those of one company, or all in use. */
  recipes(subject?: PlaybookSubject): Promise<PlaybookRecipe[]>
  /** Staff stop one for good, or let it be used again. */
  decideRecipe(id: string, decision: 'approve' | 'decline', by: { who: string; reason?: string }): Promise<PlaybookRecipe | null>
  /** Out for good. */
  eraseRecipe(id: string, by: { who: string }): Promise<boolean>
}

interface Inside {
  cipher: Cipher
  now: () => number
  on: boolean
  learns(profileId: string): boolean
  company(q: Db | Tx, subject: string): Promise<PlaybookCompany | undefined>
  /** Opens the run and says what it shows (playbook.ts `prove`). Null: no such run of this customer with this company. */
  prove(tx: Tx, profileId: string, company: PlaybookCompany, evidence: PlaybookEvidence): Promise<{ key: string; shows(kind: PlaybookKind, value: Record<string, unknown>): boolean } | null>
  knownOf(tx: Tx, profileId: string): Promise<{ known: string[]; names: string[] }>
  /** Whether this address is on record in the clear (playbook.ts). */
  addressKnown(q: Db | Tx, subject: string, address: string): Promise<boolean>
  locked<T>(subject: string, work: (tx: Tx) => Promise<T>): Promise<T>
  seal(s: string | undefined): string | null
}

/** One spelling of a recipe, whatever order its keys came in: `FormRecipe.parse` writes them in the order of the schema. */
const bodyKeyOf = (r: FormRecipe) => createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 32)
const shown = (r: Row): PlaybookRecipe => ({ id: r.id, subject: r.subject, address: r.address, provider: r.provider, asker: r.asker, status: r.status, ended: r.ended, proven: r.proven, failed: r.failed, why: r.why, learnedAt: r.learnedAt, provenAt: r.provenAt, says: recipeSays(r.body) })
/** What got through last time comes first, then what got through last. */
const bestFirst = (a: Row, b: Row) => a.failed - b.failed || b.provenAt - a.provenAt || b.proven - a.proven || (a.id < b.id ? -1 : 1)

export function createRecipeStore(db: Db, { cipher, now, on, learns, company: companyOf, prove, knownOf, addressKnown, locked, seal }: Inside): RecipeStore {
  const log = (tx: Tx, r: Pick<Row, 'id' | 'subject'>, line: Pick<typeof playbookHistory.$inferInsert, 'what' | 'before' | 'after' | 'source'> & { who?: string; reason?: string }) =>
    tx.insert(playbookHistory).values({ at: now(), subject: r.subject, factId: r.id, kind: 'recipe', value: null, what: line.what, before: line.before, after: line.after, source: line.source, who: seal(line.who), reason: seal(line.reason) })

  async function retire(tx: Tx, r: Row, ended: NonNullable<Row['ended']>, set: Partial<Row> = {}) {
    await tx.update(playbookRecipes).set({ ...set, status: 'retired', ended }).where(eq(playbookRecipes.id, r.id))
    await log(tx, r, { what: 'standing', before: 'trusted', after: 'retired', source: 'form', reason: ended === 'failed' ? `It did not get through ${RECIPE_FAILURES} times in a row.` : 'Newer ways took its place.' })
  }

  /** Keep a way through the form at this address, or bring back the same one. Not one that staff declined. */
  async function keep(tx: Tx, at: { subject: PlaybookSubject; address: string }, body: FormRecipe, key: string): Promise<string | null> {
    const bodyKey = bodyKeyOf(body)
    const there = await tx.select().from(playbookRecipes).where(and(eq(playbookRecipes.address, at.address), eq(playbookRecipes.asker, body.asker)))
    const same = there.find((r) => r.bodyKey === bodyKey)
    if (same) {
      if (same.ended === 'declined' || same.lastRun === key) return null
      await tx.update(playbookRecipes).set({ status: 'live', ended: null, failed: 0, why: null, proven: same.proven + 1, provenAt: dayOf(now()), lastRun: key }).where(eq(playbookRecipes.id, same.id))
      if (same.status === 'retired') await log(tx, same, { what: 'standing', before: 'retired', after: 'trusted', source: 'form' })
      return null
    }
    const row = { id: `pbr_${randomUUID()}`, ...at, provider: formProvider(at.address), asker: body.asker, body, bodyKey, status: 'live' as const, learnedAt: dayOf(now()), provenAt: dayOf(now()), lastRun: key }
    await tx.insert(playbookRecipes).values(row)
    await log(tx, row, { what: 'added', before: null, after: 'trusted', source: 'form' })
    for (const old of there.filter((r) => r.status === 'live').sort(bestFirst).slice(RECIPES_PER_FORM - 1)) await retire(tx, old, 'replaced')
    return row.id
  }

  return {
    async recipesFor(subject, url) {
      const company = on ? await companyOf(db, subject) : undefined
      if (!company) return { recipes: [], company: [] }
      const at = cleanAddress(url, company)
      if (!at.ok) return { recipes: [], company: recipeNames(company) }
      const provider = formProvider(at.url)
      const rows = await db.select().from(playbookRecipes).where(and(eq(playbookRecipes.status, 'live'), provider === 'own' ? eq(playbookRecipes.address, at.url) : or(eq(playbookRecipes.address, at.url), eq(playbookRecipes.provider, provider)))).orderBy(desc(playbookRecipes.proven)).limit(500)
      const own = rows.filter((r) => r.address === at.url).sort(bestFirst)
      const seen = new Set(own.map((r) => r.bodyKey))
      const shared = rows.filter((r) => {
        // Many companies with one form left the same recipe: once is enough.
        if (r.address === at.url || seen.has(r.bodyKey) || (r.misfits[misfitKey(cipher, at.url)] ?? 0) >= RECIPE_FAILURES) return false
        return seen.add(r.bodyKey)
      })
      // For whoever asks: the service leaves out those of another asker.
      return { recipes: [...own.slice(0, 8 - SHARED), ...shared.slice(0, SHARED)].flatMap((r) => {
        // One from another version of this code is left out: it must not keep the form from being sent.
        const known = FormRecipe.safeParse(r.body)
        return known.success ? [{ id: r.id, recipe: known.data }] : []
      }), company: recipeNames(company) }
    },

    async ranForm(profileId, subject, evidence, { url, result }) {
      if (!learns(profileId) || (!result.recipe && !result.recipeRuns?.length)) return null
      // One at a time over all companies: a run may count for a recipe learned at another one.
      return locked('recipes', async (tx) => {
        const company = await companyOf(tx, subject)
        const at = company && cleanAddress(url, company)
        const proof = company && (await prove(tx, profileId, company, evidence))
        if (!company || !at?.ok || !proof) return null
        const sent = proof.shows('form_address', { url: at.url })
        for (const run of result.recipeRuns ?? []) {
          const [r] = await tx.select().from(playbookRecipes).where(eq(playbookRecipes.id, run.id))
          const did = afterRun(run, sent)
          if (!r || r.status !== 'live' || r.lastRun === proof.key || did === 'nothing') continue
          const own = r.address === at.url
          const why = run.why ?? run.end
          if (did === 'worked') {
            await tx.update(playbookRecipes).set({ proven: r.proven + 1, provenAt: dayOf(now()), lastRun: proof.key, ...(own ? { failed: 0, why: null } : {}) }).where(eq(playbookRecipes.id, r.id))
            // It truly fits this company's form too: from now on it is known there by itself.
            if (!own && (await addressKnown(tx, subject, at.url))) await keep(tx, { subject, address: at.url }, FormRecipe.parse(r.body), proof.key)
          } else if (!own) await tx.update(playbookRecipes).set({ misfits: { ...r.misfits, [misfitKey(cipher, at.url)]: (r.misfits[misfitKey(cipher, at.url)] ?? 0) + 1 } }).where(eq(playbookRecipes.id, r.id))
          else if (r.failed + 1 >= RECIPE_FAILURES) await retire(tx, r, 'failed', { failed: r.failed + 1, why, lastRun: proof.key })
          else await tx.update(playbookRecipes).set({ failed: r.failed + 1, why, lastRun: proof.key }).where(eq(playbookRecipes.id, r.id))
        }
        const parsed = FormRecipe.safeParse(result.recipe)
        if (!sent || !parsed.success || recipeProblem(parsed.data, company)) return null
        // An address only this customer's case has brought may be a link made for them, and a recipe would hold it. The next customer's run there leaves one.
        if (!(await addressKnown(tx, subject, at.url))) return null
        const { known, names } = await knownOf(tx, profileId)
        // Text by text: the digits of two labels together are nobody's phone number.
        if (recipeTexts(parsed.data).some((t) => namesPerson(t, known, names))) return null
        return keep(tx, { subject, address: at.url }, parsed.data, proof.key)
      })
    },

    async recipes(subject) {
      if (!on) return []
      return (await db.select().from(playbookRecipes).where(subject ? eq(playbookRecipes.subject, subject) : eq(playbookRecipes.status, 'live')).orderBy(desc(playbookRecipes.provenAt), playbookRecipes.id)).map(shown)
    },

    async decideRecipe(id, decision, by) {
      if (!on) return null
      return locked('recipes', async (tx) => {
        const [r] = await tx.select().from(playbookRecipes).where(eq(playbookRecipes.id, id))
        if (!r) return null
        const [after] = await tx.update(playbookRecipes).set(decision === 'approve' ? { status: 'live', ended: null, failed: 0, why: null } : { status: 'retired', ended: 'declined' }).where(eq(playbookRecipes.id, id)).returning()
        await log(tx, r, { what: decision === 'approve' ? 'approved' : 'declined', before: r.status === 'live' ? 'trusted' : 'retired', after: decision === 'approve' ? 'trusted' : 'retired', source: 'staff', ...by })
        return shown(after!)
      })
    },

    async eraseRecipe(id, by) {
      return locked('recipes', async (tx) => {
        const [r] = await tx.delete(playbookRecipes).where(eq(playbookRecipes.id, id)).returning()
        if (!r) return false
        await log(tx, r, { what: 'erased', before: r.status === 'live' ? 'trusted' : 'retired', after: null, source: 'staff', who: by.who })
        return true
      })
    },
  }
}

/** Of another company's form a recipe did not fit. A hash: that address may be one that only a single customer's case has brought. */
const misfitKey = (cipher: Cipher, url: string) => cipher.digest(`playbook:misfit:${url}`)

/** The key a form run counts under, in facts and recipes alike. */
export const proofKey = (cipher: Cipher, from: string, id: string) => cipher.digest(`playbook:proof:${from}:${id}`)

/** A deleted account: the hash of its run is taken off the recipes. The recipes stay, there is nothing of the person in them. */
export async function forgetRecipeRuns(tx: Tx, cipher: Cipher, profileId: string): Promise<number> {
  const runs = [...(await tx.select({ id: formRuns.id }).from(formRuns).where(eq(formRuns.userId, profileId))), ...(await tx.select({ id: peopleSearchOptOuts.id }).from(peopleSearchOptOuts).where(eq(peopleSearchOptOuts.userId, profileId)))]
  if (!runs.length) return 0
  return (await tx.update(playbookRecipes).set({ lastRun: null }).where(inArray(playbookRecipes.lastRun, runs.map((r) => proofKey(cipher, 'form', r.id)))).returning({ id: playbookRecipes.id })).length
}
