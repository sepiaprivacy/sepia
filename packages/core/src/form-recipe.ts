// When a learned way through a form may be kept and used (docs/playbook.md "Forms learned once"). The browser service has looked at the
// same things before it handed the recipe over; this is the second lock, on our side of the wire.

import { namesState } from './match.ts'
import { cleanAddress, type PlaybookCompany, type PlaybookRefusal } from './playbook.ts'

/** Tries in a row that do not get through before a recipe is retired and the form is learned again. */
export const RECIPE_FAILURES = 2
/** Ways kept for one form and one kind of asker: a company may show two versions of its form for a while. */
export const RECIPES_PER_FORM = 3

interface RecipeLike {
  success: string
  pages: readonly {
    domain: string
    path: string
    controls: readonly { kind: string; label: string; name: string; on: boolean; chosen: string | null }[]
    steps: readonly { field: number; pick: string | null; tick: boolean | null }[]
    press: { label: string } | null
  }[]
}

const PERSONAL = /\d|@|https?:|www\./i
const NEVER_INTO = /social security|\bssn\b|passport|driver|licen[cs]e|\bid (?:number|card|document)|\bcard\b|\bcvv?c?\b|\biban\b|password|upload|captcha/i

/** True of one person and not of the next, as in `_ABOUT_ONE` of the browser service (recipe.py). */
const ABOUT_ONE =
  /\b(?:age|aged|born|birth\w*|minor|adult|teen\w*|child|children|parent|guardian|spouse|male|female|gender|sex|veteran|military|resid\w+|citizen\w*|liv(?:e|es|ed|ing)|located|state of|years? old|legal age|thirteen|sixteen|eighteen|twenty\w*|(?:over|under|above|below) the age|employees?|employment|applicant|patient|student|customer|client|subscriber|account|deceased|married|phone|social security|ssn|licen[cs]e|passport|ccpa|cpra|gdpr|vcdpa|ctdpa|ucpa|tdpsa|privacy act|european?|eu|eea|uk|united states|usa|american|canad\w+)\b/i
const BARE = /^(?:yes|no|other|none|n\/a|true|false|on|off)$/i
const OFFERS = /\b(?:marketing|newsletters?|offers?|promotion\w*|advertis\w*|deals?|mailing list|subscribe|updates|partners?|sell|sale|sold|selling|shar(?:e|es|ed|ing))\b/i
const OPTS_OUT = /\b(?:opt(?:ing|ed)?[ -]?out|do not|don't|stop|unsubscribe|withdraw|revoke|object to|limit)\b/i
const OPTS_IN = /\b(?:agree|consent|accept|receive|allow|permit|(?:not|don't)(?: \w+){0,4} opt(?:ing)?[ -]?out|opt(?:ing)?[ -]?in)\b/i
const saysOfOne = (t: string) => ABOUT_ONE.test(t) || namesState(t)
const badChoice = (t: string) => saysOfOne(t) || (OFFERS.test(t) && (!OPTS_OUT.test(t) || OPTS_IN.test(t)))

/** A choice, a button or a preset that would say something about the next person that was true of the first. */
function speaksForOne(r: RecipeLike): boolean {
  // Fields the run set itself, since the last button.
  let set = new Set<string>()
  const same = (c: { kind: string; label: string; name: string }) => `${c.kind}|${c.label}|${c.name}`
  for (const p of r.pages) {
    const here = new Set(p.steps.map((s) => s.field))
    const groups = new Set(p.steps.flatMap((s) => (p.controls[s.field]!.kind === 'radio' ? [p.controls[s.field]!.name] : [])))
    const keys = p.controls.map(same)
    const mine = p.controls.map((c, i) => here.has(i) || set.has(keys[i]!) || (c.kind === 'radio' && groups.has(c.name)))
    for (const s of p.steps) {
      const c = p.controls[s.field]!
      if (s.pick !== null && badChoice(s.pick)) return true
      if (s.tick && badChoice(c.label)) return true
    }
    for (const [i, c] of p.controls.entries()) {
      if (mine[i]) continue
      if (c.kind === 'select' && (c.chosen === null || (c.chosen !== '' && badChoice(c.chosen)))) return true
      if (c.on && badChoice(c.label)) return true
    }
    if (p.press) {
      if (BARE.test(p.press.label) || saysOfOne(p.press.label)) return true
      set = new Set()
    } else set = new Set(keys.filter((k, i) => mine[i] && keys.indexOf(k) === keys.lastIndexOf(k)))
  }
  return false
}

/** Every text of a recipe, to be compared with what we know of the person. */
export const recipeTexts = (r: RecipeLike): string[] => [r.success, ...r.pages.flatMap((p) => [p.path, p.press?.label ?? '', ...p.controls.flatMap((c) => [c.label, c.name, c.chosen ?? '']), ...p.steps.map((s) => s.pick ?? '')])].filter(Boolean)

/** What stands against keeping it, or null. */
export function recipeProblem(r: RecipeLike, company: PlaybookCompany): PlaybookRefusal | null {
  for (const p of r.pages) {
    const a = cleanAddress(`https://${p.domain}${p.path.replace(/[*~]/g, 'x').replace(/#/g, '1')}`, company)
    if (!a.ok) return a.why
    if (p.steps.some((s) => { const c = p.controls[s.field]!; return c.kind === 'password' || c.kind === 'file' || NEVER_INTO.test(`${c.label} ${c.name.replace(/[_-]+/g, ' ')}`) })) return 'bad_value'
  }
  return recipeTexts(r).some((t) => PERSONAL.test(t) || namesState(t)) || speaksForOne(r) ? 'personal_data' : null
}

/** What a company is called, for the browser service to take out of a form's words. The first part of its domain too, if it is a word of some length. */
export const recipeNames = (c: PlaybookCompany): string[] => [...new Set([c.name, ...(c.names ?? []), ...c.domains.flatMap((d) => [d, d.split('.')[0]!])])].filter((n) => n.length >= 4 && n.length <= 120).slice(0, 20)

/** What a run says about a recipe. A human check, somebody else asking or a fault of ours says nothing. */
export function afterRun(run: { end: string }, sent: boolean): 'worked' | 'failed' | 'nothing' {
  if (run.end === 'worked') return sent ? 'worked' : 'failed'
  return run.end === 'stopped' || run.end === 'no_fit' ? 'failed' : 'nothing'
}
