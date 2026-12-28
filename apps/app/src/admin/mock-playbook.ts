import { planText, waitsForOwner, type AdminActionRow, type AdminPlaybook, type AdminPlaybookCompany, type PlaybookApproach, type PlaybookChange, type PlaybookEntry, type PlaybookFact, type PlaybookGlance, type PlaybookRecipe, type PlaybookSource, type PlaybookTally, type PlaybookValue } from '@sepia/contracts'
import { playbookSlot, type PlaybookKind, type PlaybookResult, type PlaybookSubject } from '@sepia/core'
import { ApiError } from '../api/types'
import type { AdminApi, Scene } from './client'
import { glanceOf } from './playbook-say'

// The playbook on made-up data: `today` knows only what is public, in `trouble` something waits for the owner, `busy` has learned a lot. No
// company here is a real one.

const DAY = 86_400_000
const START = Date.now()
const ago = (days: number) => START - days * DAY
const ME = 'staff@example.com'
const slug = (name: string) => name.toLowerCase().replace(/ /g, '-')

const tally = (results: PlaybookTally['results'], daysToAnswer: number | null = null, daysToEnd: number | null = null, proven = 0): PlaybookTally => ({ total: Object.values(results).reduce((n, x) => n + x, 0), results, proven, daysToAnswer, daysToEnd })
function outcomes(email: PlaybookTally | null, form: PlaybookTally | null, more: Partial<PlaybookEntry['outcomes']> = {}): PlaybookEntry['outcomes'] {
  const both: PlaybookTally['results'] = {}
  for (const t of [email, form]) for (const [k, n] of Object.entries(t?.results ?? {}) as [PlaybookResult, number][]) both[k] = (both[k] ?? 0) + n
  const main = email && (!form || email.total >= form.total) ? email : form
  return { ...tally(both, main?.daysToAnswer ?? null, main?.daysToEnd ?? null, (email?.proven ?? 0) + (form?.proven ?? 0)), byChannel: { ...(email ? { email } : {}), ...(form ? { form } : {}) }, byLetter: {}, byLaw: {}, ...more }
}

interface One {
  subject: PlaybookSubject
  name: string
  facts: PlaybookFact[]
  outcomes: PlaybookEntry['outcomes']
  approaches: PlaybookApproach[]
  recipes: PlaybookRecipe[]
  history: PlaybookChange[]
}

function makeCompanies(scene: Scene): One[] {
  let n = 0
  const id = (kind: string) => `${kind}_${String(++n).padStart(4, '0')}`
  const one = (name: string, role: 'broker' | 'ps' = 'broker'): One => ({ subject: `${role}:${role === 'ps' ? slug(name).replace(/-/g, '') : slug(name)}`, name, facts: [], outcomes: outcomes(null, null), approaches: [], recipes: [], history: [] })
  const add = <K extends PlaybookKind>(c: One, kind: K, value: PlaybookValue<K>, source: PlaybookSource, more: Partial<PlaybookFact> = {}) => {
    const at = more.firstSeenAt ?? ago(source === 'catalog' ? 20 : 9)
    const f: PlaybookFact = { id: id('pbf'), subject: c.subject, kind, value, standing: 'trusted', sources: [source], page: null, readAt: null, confirmed: 0, contradicted: 0, customers: 0, firstSeenAt: at, lastSeenAt: at, stale: false, ...(source === 'research' ? { page: `https://www.${slug(c.name)}.example/privacy`, readAt: ago(8) } : {}), ...(source === 'reply' || source === 'form' || source === 'bounce' ? { customers: 3, confirmed: 4 } : {}), ...more }
    c.facts.push(f)
    c.history.unshift({ id: n, at, subject: c.subject, factId: f.id, kind, value, what: 'added', before: null, after: f.standing, source, who: null, reason: null })
    return f
  }
  const known = (name: string) => {
    const c = one(name)
    add(c, 'contact_email', { email: `privacy@${slug(name)}.example` }, 'catalog')
    add(c, 'privacy_page', { url: `https://www.${slug(name)}.example/privacy` }, 'catalog')
    add(c, 'usual_days', { step: 'delete', days: 30 }, 'catalog')
    return c
  }
  const site = (name: string) => {
    const c = one(name, 'ps')
    add(c, 'form_address', { url: `https://${slug(name).replace(/-/g, '')}.example/opt-out` }, 'catalog')
    add(c, 'confirmation', { by: 'email_link' }, 'catalog')
    add(c, 'field', { field: 'listing_url', required: true }, 'catalog')
    return c
  }

  const foundry = known('Data Foundry')
  const names = ['Audience Mill', 'Contact Quarry', 'Lead Orchard', 'Persona Works', 'Shopper Ledger', 'Signal Barn', 'Market Attic', 'Prospect Bay', 'Reach Harbor', 'List Supply Co', 'Segment House', 'Mail Merge Partners'].map(known)
  const [mill, quarry, orchard, persona, ledger] = names as [One, One, One, One, One]
  const findfolk = site('FindFolk')
  const sites = [findfolk, ...['Lookup Lane', 'People Harbor', 'Who Is Near'].map(site)]
  const lost = one('Quiet Ledger')
  const all = [foundry, ...names, ...sites, lost]
  if (scene === 'today') return all

  const busy = scene === 'busy'
  const x = busy ? 10 : 1
  // One we know well: letters work for most, and it wants its form for the rest.
  foundry.outcomes = outcomes(tally({ deleted: 8 * x, refused: x, silent: x }, 6, 19), busy ? tally({ deleted: 28, no_record: 2 }, 2, 9) : null, { byLetter: { request: tally({ deleted: 5 * x }, 6, 9), reminder: tally({ deleted: 3 * x, refused: x }, 6, 40), final_notice: tally({ silent: x }) }, byLaw: { 'us-ca': tally({ deleted: 7 * x, refused: x }), 'us-tx': tally({ deleted: x, silent: x }) } })
  add(foundry, 'channel', { channel: 'email', works: true }, 'reply')
  add(foundry, 'preferred_channel', { channel: 'form' }, 'reply')
  add(foundry, 'form_address', { url: 'https://www.data-foundry.example/your-choices' }, 'research')
  add(foundry, 'form_provider', { provider: 'onetrust' }, 'form')
  add(foundry, 'field', { field: 'full_name', required: true }, 'form')
  add(foundry, 'field', { field: 'email', required: true }, 'form')
  add(foundry, 'field', { field: 'phone', required: false }, 'research')
  add(foundry, 'confirmation', { by: 'email_link' }, 'reply')
  add(foundry, 'nuance', { about: 'reply', text: 'The first reply is automatic. The real answer comes from another address about a week later.' }, 'reply', { customers: 2, confirmed: 2 })
  add(foundry, 'human_check', { present: true }, 'form', { standing: 'proposed', customers: 1, confirmed: 1, firstSeenAt: ago(2) })
  foundry.recipes.push({ id: id('pbr'), subject: foundry.subject, address: 'https://www.data-foundry.example/your-choices', provider: 'onetrust', asker: 'self' as PlaybookRecipe['asker'], status: 'live', ended: null, proven: busy ? 31 : 4, failed: 0, why: null, learnedAt: ago(30), provenAt: ago(1), says: 'One page. Fills in the full name and the email, chooses “Delete my data”, and presses “Submit”.' })

  mill.outcomes = outcomes(tally({ deleted: x, refused: 2 * x, silent: 5 * x }, 11, 44), null)
  add(mill, 'channel', { channel: 'form', works: true }, 'form')
  add(mill, 'form_address', { url: 'https://www.audience-mill.example/request' }, 'reply')
  const evidence = [...mill.facts.slice(-2).map((f) => f.id), 'pbo_1', 'pbo_2', 'pbo_3', 'pbo_4', 'pbo_5', 'pbo_6']
  const plan = { first: 'form', sayWhenStalled: null, waitDays: 0 } as const
  mill.approaches.push({ id: id('pba'), subject: mill.subject, plan, says: planText(plan), status: 'trial', reason: 'Most letters get no answer, and the one form that was sent there was answered within a week.', evidence, createdAt: ago(12), usedAt: null, endedAt: null, ended: null, approved: false, tried: { n: 3, points: 3, days: 7 }, before: { n: 5, points: 1, days: 44 } })

  quarry.outcomes = outcomes(tally({ bounced: 3 * x }), null)
  add(quarry, 'dead_address', { address: 'privacy@contact-quarry.example' }, 'bounce')
  quarry.facts = quarry.facts.filter((f) => f.kind !== 'privacy_page')

  orchard.outcomes = outcomes(tally({ deleted: 9 * x, no_record: 3 * x }, 3, 12), null)
  add(orchard, 'identity_demanded', { demanded: true }, 'reply', { standing: 'doubtful', contradicted: 3, customers: 2, confirmed: 2 })
  persona.outcomes = outcomes(tally({ deleted: 4 * x, opted_out: 2 * x }, 1, 5), null)
  ledger.outcomes = outcomes(null, tally({ deleted: 5 * x }, 0, 2))
  add(ledger, 'preferred_channel', { channel: 'form' }, 'research')
  add(ledger, 'form_address', { url: 'https://www.shopper-ledger.example/privacy-request' }, 'research')
  findfolk.outcomes = outcomes(null, tally({ deleted: 7 * x, opted_out: x, refused: x }, 0, 4, 7 * x))
  if (busy) {
    for (const [i, c] of names.slice(5).entries()) c.outcomes = outcomes(tally({ deleted: 12 + i * 3, no_record: i, silent: i % 3 }, 2 + i, 10 + 2 * i), null)
    const wait = { first: null, sayWhenStalled: 'name_what_is_missing', waitDays: 10 } as const
    persona.approaches.push({ id: id('pba'), subject: persona.subject, plan: wait, says: planText(wait), status: 'in_use', reason: 'It answers late and then in full, and a reminder that asks what is missing brings the rest.', evidence: ['pbo_7', 'pbo_8', 'pbo_9'], createdAt: ago(90), usedAt: ago(20), endedAt: null, ended: null, approved: false, tried: { n: 24, points: 21, days: 5 }, before: { n: 22, points: 13, days: 9 } })
    all.push(...Array.from({ length: 480 }, (_, i) => known(`Company ${i + 1}`)))
  } else {
    // What waits for the owner.
    add(quarry, 'contact_email', { email: 'requests@contact-quarry.example' }, 'research', { standing: 'proposed' })
    for (const [i, c] of names.slice(6, 9).entries()) add(c, 'contact_email', { email: `${['dsar', 'optout', 'choices'][i]}@${slug(c.name)}.example` }, 'research', { standing: 'proposed' })
    for (const [c, about, text] of [[orchard, 'form', 'The form takes one address per request and forgets what was typed after ten minutes.'], [ledger, 'timing', 'Requests that arrive in December are answered in January.'], [foundry, 'channel', 'The privacy page names the form and postal mail, and no mailbox.']] as const) add(c, 'nuance', { about, text }, 'research', { standing: 'proposed' })
    add(persona, 'nuance', { about: 'reply', text: 'Its first answer asks which brand the request is about.' }, 'reply', { standing: 'proposed', customers: 1, confirmed: 1 })
  }
  return all
}

type Playbook = Pick<AdminApi, 'playbook' | 'company' | 'tell' | 'decide'>

/** `note` writes a line of the made-up admin log. `inSites`: which keys have a page there. */
export function mockPlaybook(scene: Scene, note: (action: AdminActionRow['action'], outcome: AdminActionRow['outcome'], about: Partial<AdminActionRow>) => void, inSites: (key: string) => boolean): Playbook & { waiting(): number } {
  const all = makeCompanies(scene)
  let n = 5_000
  const wait = () => new Promise<void>((r) => setTimeout(r, 150))
  const find = (key: string) => {
    const c = all.find((x) => x.subject === key)
    if (!c) throw new ApiError(404, '', 'not_found')
    return c
  }
  const view = (c: One): AdminPlaybookCompany => structuredClone({ key: c.subject, name: c.name, learning: true, entry: { subject: c.subject, name: c.name, facts: c.facts, outcomes: c.outcomes, weRefuse: c.facts.some((f) => f.kind === 'field' && (f.value as PlaybookValue<'field'>).field === 'phone') ? (['phone'] as const).slice() : [] }, approaches: c.approaches, recipes: c.recipes, history: [...c.history].sort((a, b) => b.at - a.at), related: null, site: inSites(c.subject) })
  const log = (c: One, f: PlaybookFact, what: PlaybookChange['what'], before: PlaybookFact['standing'] | null) => c.history.unshift({ id: ++n, at: Date.now(), subject: c.subject, factId: f.id, kind: f.kind, value: f.value, what, before, after: f.standing, source: 'staff', who: ME, reason: null })
  const waiting = () => all.flatMap((c) => c.facts.filter(waitsForOwner).map((f) => ({ ...f, name: c.name }))).sort((a, b) => Number(b.kind === 'contact_email') - Number(a.kind === 'contact_email'))
  const glance = (c: One): PlaybookGlance => {
    const g = glanceOf(view(c))
    const t = c.outcomes
    return { ...g, weak: !g.reach && t.total ? 'no_way' : c.facts.some((f) => f.standing === 'doubtful') ? 'doubt' : t.total >= 5 && ((t.results.deleted ?? 0) + (t.results.no_record ?? 0)) / t.total < 0.3 ? 'poor' : null }
  }
  return {
    waiting: () => waiting().length,
    async playbook() {
      await wait()
      const approaches = all.flatMap((c) => c.approaches.filter((a) => a.status === 'trial' || a.status === 'in_use').map((a) => ({ ...a, name: c.name })))
      const old = scene === 'today' ? [] : all.slice(0, scene === 'busy' ? 40 : 3).map((c) => c.facts[0]!).filter(Boolean)
      return structuredClone({ on: true, learning: true, companies: all.map(glance).sort((a, b) => a.name.localeCompare(b.name)), waiting: waiting(), waitingTotal: waiting().length, approaches, forms: all.reduce((s, c) => s + c.recipes.filter((r) => r.status === 'live').length, 0), old } satisfies AdminPlaybook)
    },
    async company(key) {
      await wait()
      return view(find(key))
    },
    async tell(key, { facts }) {
      await wait()
      const c = find(key)
      const refused: { index: number; say: string }[] = []
      note('playbook_told', 'asked', { site: key, siteName: c.name })
      facts.forEach(({ kind, value }, index) => {
        const address = String(value.url ?? value.email ?? value.address ?? '')
        if (address && !address.includes(`${slug(c.name)}.example`) && !address.includes(`${slug(c.name).replace(/-/g, '')}.example`)) return void refused.push({ index, say: 'That address is not on the company\'s own domains or a known privacy vendor\'s. Staff can approve a domain first.' })
        const slot = playbookSlot(kind, value)
        for (const f of c.facts) if (f.kind === kind && f.standing !== 'retired' && (slot ? playbookSlot(f.kind, { ...f.value }) === slot : kind === 'contact_email')) {
          const before = f.standing
          f.standing = 'retired'
          log(c, f, 'corrected', before)
        }
        const f: PlaybookFact = { id: `pbf_${++n}`, subject: c.subject, kind, value: value as PlaybookValue, standing: 'trusted', sources: ['staff'], page: null, readAt: null, confirmed: 0, contradicted: 0, customers: 0, firstSeenAt: Date.now(), lastSeenAt: Date.now(), stale: false }
        c.facts.push(f)
        log(c, f, 'added', null)
      })
      note('playbook_told', refused.length === facts.length ? 'refused' : 'done', { site: key, siteName: c.name })
      return { company: view(c), refused }
    },
    async decide(key, { id, decision }) {
      await wait()
      const c = find(key)
      const action = decision === 'approve' ? 'playbook_approved' : 'playbook_declined'
      note(action, 'asked', { site: key, siteName: c.name })
      const f = c.facts.find((x) => x.id === id)
      const a = c.approaches.find((x) => x.id === id)
      const r = c.recipes.find((x) => x.id === id)
      if (f) {
        const before = f.standing
        f.standing = decision === 'approve' ? 'trusted' : 'retired'
        if (decision === 'approve') f.sources = [...new Set([...f.sources, 'staff' as const])]
        log(c, f, decision === 'approve' ? 'approved' : 'declined', before)
      } else if (a) Object.assign(a, decision === 'approve' ? { status: 'in_use', usedAt: Date.now(), approved: true } : { status: 'declined', ended: 'declined', endedAt: Date.now() })
      else if (r) Object.assign(r, decision === 'approve' ? { status: 'live', ended: null } : { status: 'retired', ended: 'declined' })
      note(action, 'done', { site: key, siteName: c.name })
      return view(c)
    },
  }
}
