// Learned ways through forms, on a real Postgres: what gets in, who gets them, when one is given up. Every person and company is invented.
// The recipe is one the browser service really wrote down (services/browser/tests/recipe_example.json).

import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FillResult, FormRecipe, KnownRecipe, recipeSays, type RecipeRun } from '@sepia/contracts'
import type { PlaybookCompany, PlaybookSubject } from '@sepia/core'
import example from '../../../services/browser/tests/recipe_example.json' with { type: 'json' }
import { closeDb, createCipher, createDb, createPlaybookStore, createStore, type AppStore, type Db, type PlaybookStore } from '../src/index.ts'
import { createTestDatabase } from '../src/testing.ts'

const DATABASE_URL = process.env.DATABASE_URL
const DAY = 86_400_000

describe('a recipe on the wire', () => {
  it('what the browser service writes is what this side reads, and nothing more is let in', () => {
    expect(FormRecipe.parse(example)).toEqual(example)
    expect(recipeSays(FormRecipe.parse(example))).toBe('Fills in full name, email, region. Chooses "delete my personal information", "i am the consumer", "i confirm that the information is accurate". Presses "send request". Then the page says "your request has been received. reference number: *".')
    const page = example.pages[0]!
    for (const bad of [{ ...example, typed: 'x' }, { ...example, pages: [{ ...page, steps: [{ field: 0, value: 'Corvin Tarrow', pick: null, tick: null }] }] }, { ...example, pages: [{ ...page, steps: [{ field: 40, value: 'email', pick: null, tick: null }] }] }]) expect(FormRecipe.safeParse(bad).success).toBe(false)
    // One that cannot be read never makes the result of a sent form unreadable.
    const result = { outcome: 'submitted', finalUrl: null, screenshot: null, notes: '', steps: 1, model: 'm', seconds: 1 }
    expect(FillResult.parse({ ...result, recipe: { version: 9 }, recipeRuns: 'x' })).toEqual(result)
  })
})

describe.skipIf(!DATABASE_URL)('learned ways through forms (Postgres)', () => {
  let drop: () => Promise<void>
  let db: Db
  let store: AppStore
  let book: PlaybookStore
  let clock = Date.parse('2026-12-28T12:00:00Z')
  const cipher = createCipher(randomBytes(32).toString('base64'))
  const company = (subject: string): PlaybookCompany | undefined => {
    const m = subject.match(/^broker:(firm\d+)$/)
    return m ? { subject: subject as PlaybookSubject, name: `Firm ${m[1]!.slice(4)}`, domains: [`${m[1]}.example`], email: `privacy@${m[1]}.example` } : undefined
  }
  const options = { cipher, now: () => clock, company, on: true, learn: true }
  beforeAll(async () => {
    const t = await createTestDatabase(DATABASE_URL!)
    drop = t.drop
    db = createDb(t.url)
    store = createStore(db, { cipher, now: () => clock })
    book = createPlaybookStore(db, options)
  })
  afterAll(async () => {
    await closeDb(db)
    await drop()
  })

  let n = 0
  let c = 0
  const firm = () => `firm${++c}`
  async function person(name = 'Corvin Tarrow', city = 'Fallon') {
    const id = `user_rc_${++n}`
    await store.ensureCustomer(id)
    await store.updateCustomer(id, { legalName: name, jurisdiction: 'us-ca', city, region: 'NV', status: 'active' })
    return id
  }
  const recipe = (id: string, change: Record<string, unknown> = {}, page: Record<string, unknown> = {}) => FormRecipe.parse({ ...example, pages: [{ ...example.pages[0], domain: `${id}.example`, path: '/opt-out', ...page }], ...change })
  const own = (id: string) => `https://${id}.example/opt-out`
  /** A form run of this customer with this company, stored as the product stores it, and what the playbook makes of it. */
  async function ran(userId: string, id: string, r: Partial<FillResult> = {}, url = own(id), key = randomBytes(6).toString('hex'), known = true) {
    // Read on the company's own page before, as most are.
    if (known) await book.research({ format: 1, facts: [{ subject: `broker:${id}`, kind: 'form_address', value: { url: url.replace(/[?#].*$/, '') }, page: `https://${id}.example/privacy`, readOn: '2026-12-20' }] })
    const [there] = await db.$client`select ref from requests where user_id = ${userId} and broker_id = ${id}`
    const ref = (there?.ref as string) ?? `req-${randomBytes(8).toString('hex')}`
    if (!there) await store.saveRequest(userId, { ref, brokerId: id, jurisdiction: 'us-ca', channel: 'form', state: 'form_needed', escalation: 0, refusals: 0, sentAt: clock - DAY, answered: [], deletionChased: false })
    const result: FillResult = { outcome: 'submitted', finalUrl: url, screenshot: null, notes: '', steps: 3, model: 'm', seconds: 9, filled: [], missing: [], ...r }
    const evidence = { from: 'form', id: await store.addFormRun(userId, ref, result, { url, jobKey: `${ref}:${key}` }) } as const
    return book.ranForm(userId, `broker:${id}`, evidence, { url, result })
  }
  const known = async (id: string, url = own(id)) => (await book.recipesFor(`broker:${id}`, url)).recipes
  const run = (id: string, end: RecipeRun['end'], why?: string): Partial<FillResult> => ({ recipeRuns: [{ id, end, ...(why ? { why } : {}) }] })

  it('one proven run is enough for everybody, and nothing of the person is in it', async () => {
    const id = firm()
    const a = await person()
    const made = await ran(a, id, { recipe: recipe(id) }, `${own(id)}?case=88112233#top`)
    expect(made).toMatch(/^pbr_/)
    const got = await book.recipesFor(`broker:${id}`, `${own(id)}/`)
    expect(got.recipes).toEqual([{ id: made, recipe: recipe(id) }])
    expect(KnownRecipe.array().parse(got.recipes)).toEqual(got.recipes)
    expect(got.company).toEqual([`Firm ${id.slice(4)}`, `${id}.example`, id])
    expect(await known(id, `https://${id}.example/other`)).toEqual([])
    const kept = JSON.stringify([await db.$client`select * from playbook_recipes`, await db.$client`select * from playbook_history`])
    for (const s of [a, 'req-', '88112233', 'Tarrow', 'tarrow', 'fallon', 'case=']) expect(kept.includes(s), s).toBe(false)
    expect((await book.history(`broker:${id}`)).filter((h) => h.kind === 'recipe').map((h) => [h.what, h.after])).toEqual([['added', 'trusted']])
    // The person leaves, the way stays, and the hash of their run goes.
    await store.deleteProfile(a, { login: false, kind: 'account', tombstoneDays: 1 })
    expect(await known(id)).toHaveLength(1)
    expect((await db.$client`select last_run from playbook_recipes where id = ${made}`)[0]!.last_run).toBeNull()
  })

  it('nothing gets in without a proven run of that customer at that company and that address', async () => {
    const [id, other] = [firm(), firm()]
    const a = await person()
    for (const r of [{ outcome: 'unconfirmed' }, { outcome: 'failed' }, { outcome: 'submitted', kind: 'confirm' }] as Partial<FillResult>[]) expect(await ran(a, id, { ...r, recipe: recipe(id) })).toBeNull()
    // Somebody else's run, another company's, no run at all.
    const result = { outcome: 'submitted' as const, recipe: recipe(id) }
    await ran(a, other)
    const theirs = { from: 'form' as const, id: (await db.$client`select id from form_runs where user_id = ${a} order by at desc, id limit 1`)[0]!.id as string }
    expect(await book.ranForm(await person(), `broker:${other}`, theirs, { url: own(other), result })).toBeNull()
    expect(await book.ranForm(a, `broker:${id}`, { from: 'form', id: 'form_nothing' }, { url: own(id), result })).toBeNull()
    // The run was at another address than the one it is said to be for.
    const [mine] = await db.$client`select f.id from form_runs f join requests r on r.ref = f.ref where f.user_id = ${a} and r.broker_id = ${other} limit 1`
    expect(await book.ranForm(a, `broker:${other}`, { from: 'form', id: mine!.id as string }, { url: `https://${other}.example/else`, result: { outcome: 'submitted', recipe: recipe(other) } })).toBeNull()
    expect(await known(id)).toEqual([])
    expect(await known(other)).toEqual([])
  })

  it('a recipe with anything personal, off the company\'s domains or into a forbidden field is refused', async () => {
    const id = firm()
    const a = await person('Corvin Tarrow', 'Fallon')
    const control = example.pages[0]!.controls[0]!
    const labelled = (label: string, more = {}) => recipe(id, {}, { controls: [{ ...control, label, ...more }, ...example.pages[0]!.controls.slice(1)] })
    const bad = [
      labelled('name of mr tarrow'), labelled('hello corvin'), labelled('call 5551234567'), labelled('mail desk@else.example'), labelled('social security number'), labelled('', { kind: 'password' }), labelled('', { name: 'card_number' }),
      recipe(id, { success: 'thank you corvin, we have it' }), recipe(id, {}, { path: '/removed/tarrow-c' }), recipe(id, {}, { path: '/t/9f8e7d6c5b4a3f2e1d' }), recipe(id, {}, { domain: 'evil.example' }),
      recipe(id, {}, { press: { kind: 'button', label: 'remove tarrow', maybe: false } }),
    ]
    for (const r of bad) expect(await ran(a, id, { recipe: r }), JSON.stringify(r).slice(0, 200)).toBeNull()
    expect(await known(id)).toEqual([])
  })

  it('an address only one customer brought is in no recipe: the next customer there leaves one', async () => {
    const id = firm()
    const [a, b] = [await person(), await person('Ilse Marrowby', 'Astoria')]
    const url = `https://${id}.example/privacy/send/abcdefgh`
    const at = recipe(id, {}, { path: '/privacy/send/abcdefgh' })
    const send = async (p: string) => {
      const made = await ran(p, id, { recipe: at }, url, undefined, false)
      const [run] = await db.$client`select id from form_runs where user_id = ${p} order by at desc limit 1`
      await book.note(p, { subject: `broker:${id}`, kind: 'form_address', value: { url }, evidence: { from: 'form', id: run!.id as string } })
      return made
    }
    expect(await send(a)).toBeNull()
    expect(JSON.stringify([await db.$client`select * from playbook_recipes`, await db.$client`select * from playbook_facts`, await db.$client`select * from playbook_history`, await db.$client`select * from playbook_pending`])).not.toContain('abcdefgh')
    await send(b)
    expect(await ran(b, id, { recipe: at }, url, undefined, false)).toMatch(/^pbr_/)
    expect(await known(id, url)).toHaveLength(1)
  })

  it('what speaks for one person only is refused here too, whatever the browser service let through', async () => {
    const id = firm()
    const jo = await person('Jo Tarrow', 'Fallon')
    const controls = example.pages[0]!.controls
    const select = { kind: 'select', label: 'where you live', name: 'res', required: false, on: false, options: '0123456789abcdef', chosen: 'nevada resident' }
    const page = example.pages[0]!
    const bad = [
      recipe(id, { success: 'thanks jo, your request has been received.' }), recipe(id, { success: 'your nevada privacy request has been received.' }),
      recipe(id, {}, { controls: [...controls, select] }), recipe(id, {}, { controls: [...controls, { ...select, chosen: 'eu resident' }] }), recipe(id, {}, { controls: [...controls, { ...select, chosen: null }] }),
      recipe(id, {}, { controls: [...controls, { ...select, kind: 'checkbox', label: 'send me offers', options: null, chosen: null, on: true }] }),
      recipe(id, {}, { press: { kind: 'button', label: 'submit as nevada resident', maybe: false } }), recipe(id, {}, { press: { kind: 'button', label: 'yes', maybe: false } }), recipe(id, {}, { press: { kind: 'link', label: 'i am an eu resident', maybe: false } }),
      recipe(id, {}, { controls: controls.map((c, i) => (i === 6 ? { ...c, label: 'i agree to receive marketing emails' } : c)) }),
      recipe(id, {}, { steps: page.steps.map((s) => (s.pick ? { ...s, pick: 'i am over eighteen' } : s)) }),
    ]
    for (const r of bad) expect(await ran(jo, id, { recipe: r }), JSON.stringify(r).slice(-300)).toBeNull()
    expect(await ran(jo, id, { recipe: recipe(id, {}, { controls: [...controls, { ...select, label: 'topic', chosen: 'delete my data' }, { ...select, chosen: '' }] }) })).toMatch(/^pbr_/)
  })

  it('one that fails twice in a row is retired and learned again; a success in between forgives', async () => {
    const id = firm()
    const [a, b] = [await person(), await person('Ilse Marrowby', 'Astoria')]
    const first = (await ran(a, id, { recipe: recipe(id) }))!
    await ran(b, id, { outcome: 'blocked', ...run(first, 'no_fit') })
    await ran(b, id, { model: 'recipe', ...run(first, 'worked') })
    // The same run twice, a human check, somebody else asking and a fault of ours are no failures.
    await ran(b, id, { outcome: 'failed', ...run(first, 'stopped', 'form_changed') }, own(id), 'same')
    await ran(b, id, { outcome: 'failed', ...run(first, 'stopped', 'form_changed') }, own(id), 'same')
    for (const end of ['in_the_way', 'not_for_this', 'broke'] as const) await ran(b, id, { outcome: 'failed', ...run(first, end) })
    expect(await book.recipes(`broker:${id}`)).toMatchObject([{ status: 'live', failed: 1, proven: 2, why: 'form_changed' }])
    // The second failure in a row. The model finished the form, and left the new way.
    const changed = recipe(id, { success: 'we have received your request' })
    const second = await ran(a, id, { ...run(first, 'stopped', 'unknown_page'), recipe: changed })
    expect((await known(id)).map((r) => r.id)).toEqual([second])
    expect(await book.recipes(`broker:${id}`)).toEqual(expect.arrayContaining([expect.objectContaining({ id: first, status: 'retired', ended: 'failed', failed: 2, why: 'unknown_page' })]))
    // The form is as it was again: the same way comes back, as the same recipe.
    clock += 2 * DAY
    expect(await ran(b, id, { recipe: recipe(id) })).toBeNull()
    expect((await known(id)).map((r) => r.id)).toEqual([first, second])
    expect((await book.history(`broker:${id}`)).filter((h) => h.factId === first).map((h) => [h.what, h.before, h.after])).toEqual([['standing', 'retired', 'trusted'], ['standing', 'trusted', 'retired'], ['added', null, 'trusted']])
    // Every step was taken, and still nothing proves it: that is a failure too.
    await ran(b, id, { outcome: 'unconfirmed', ...run(first, 'worked') })
    expect((await known(id)).map((r) => r.id)).toEqual([second, first])
  })

  it('a form of one provider is offered to its other customers, and stays only where it fits', async () => {
    const [x, y, z] = [firm(), firm(), firm()]
    const at = (k: number) => `https://privacyportal.onetrust.com/webform/0f1e2d3c-aaaa-bbbb-cccc-00000000000${k}/0f1e2d3c-aaaa-bbbb-dddd-00000000000${k}`
    const shared = recipe(x, {}, { domain: 'onetrust.com', path: '/webform/*/*' })
    const a = await person()
    const first = (await ran(a, x, { recipe: shared }, at(1)))!
    expect((await known(y, at(2))).map((r) => r.id)).toEqual([first])
    expect(await known(y), 'not for a form of the company\'s own').toEqual([])
    // It fitted there: that company has it by itself now, and the other one is not offered twice.
    await ran(await person(), y, { model: 'recipe', ...run(first, 'worked') }, at(2))
    const mine = await known(y, at(2))
    expect(mine).toEqual([{ id: expect.not.stringMatching(first), recipe: shared }])
    expect(await book.recipes(`broker:${y}`)).toMatchObject([{ address: at(2), provider: 'onetrust', status: 'live' }])
    // It does not fit the third: left alone there after two tries, and still good for the first.
    for (let i = 0; i < 2; i++) {
      const offered = await known(z, at(3))
      expect(offered).toHaveLength(1)
      for (const r of await db.$client`select id from playbook_recipes where provider = 'onetrust'`) await ran(await person(), z, { outcome: 'failed', ...run(r.id as string, 'no_fit') }, at(3))
    }
    expect(await known(z, at(3))).toEqual([])
    expect((await known(x, at(1))).map((r) => r.id)).toEqual([first])
  })

  it('staff can stop one for good, bring it back and take it out; switched off, nothing is read or kept', async () => {
    const id = firm()
    const a = await person()
    const made = (await ran(a, id, { recipe: recipe(id) }))!
    expect(await book.decideRecipe(made, 'decline', { who: 'owner@home.example' })).toMatchObject({ status: 'retired', ended: 'declined' })
    expect(await ran(await person(), id, { recipe: recipe(id) })).toBeNull()
    expect(await known(id), 'learned again, it stays away').toEqual([])
    await book.decideRecipe(made, 'approve', { who: 'owner@home.example' })
    expect(await known(id)).toHaveLength(1)
    for (const off of [{ on: false, learn: true }, { on: true, learn: false }]) {
      const closed = createPlaybookStore(db, { ...options, ...off })
      expect((await closed.recipesFor(`broker:${id}`, own(id))).recipes).toHaveLength(off.on ? 1 : 0)
      expect(await closed.ranForm(a, `broker:${id}`, { from: 'form', id: 'x' }, { url: own(id), result: { outcome: 'submitted', recipe: recipe(id) } })).toBeNull()
    }
    expect(await book.eraseRecipe(made, { who: 'owner@home.example' })).toBe(true)
    expect(await known(id)).toEqual([])
    // Not in the file that others get.
    expect(JSON.stringify(await book.exportFile({ learned: true }))).not.toContain('send request')
  })

  it('a form keeps three ways at most, the ones that worked last', async () => {
    const id = firm()
    const ids: (string | null)[] = []
    for (let i = 0; i < 4; i++) {
      clock += DAY
      ids.push(await ran(await person(), id, { recipe: recipe(id, { success: `your request has been received ${'abcd'[i]}` }) }))
    }
    expect((await known(id)).map((r) => r.id)).toEqual([ids[3], ids[2], ids[1]])
  })
})
