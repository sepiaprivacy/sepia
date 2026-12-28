// The way through a form that provably went through once, as the browser service writes it down and takes it again
// (services/browser/app/recipe.py; docs/playbook.md "Forms learned once"). About the form only. A step names one of our values
// ("email") and never holds it. Strict: a recipe with anything more in it is no recipe.

import { z } from 'zod'

const Label = z.string().max(300)
const Mark = z.string().regex(/^[0-9a-f]{16}$/)

export const RecipeControl = z.strictObject({
  kind: z.enum(['text', 'email', 'tel', 'number', 'date', 'url', 'password', 'file', 'other', 'textarea', 'select', 'checkbox', 'radio', 'widget', 'button', 'link']),
  /** As a screen reader says it, in small letters, with `~` for the company's name and `#` for a number. */
  label: Label,
  /** Its name in the page's code, without what is made up for each visit. */
  name: z.string().max(80),
  required: z.boolean(),
  /** Ticked when the page is opened. */
  on: z.boolean(),
  /** A fingerprint of a dropdown's options. */
  options: z.union([Mark, z.literal('many')]).nullable(),
  /** What a dropdown nobody touched says: empty while it only asks to choose. Null: a step chose, or it is no dropdown. */
  chosen: Label.nullable(),
})

export const RecipeStep = z.strictObject({
  field: z.number().int().min(0).max(79),
  /** The name of the value that goes in, never the value. */
  value: z.string().regex(/^[a-zA-Z]{2,30}$/).nullable(),
  /** An option about the request. */
  pick: Label.nullable(),
  tick: z.boolean().nullable(),
}).refine((s) => [s.value, s.pick, s.tick].filter((x) => x !== null).length === 1, 'a step does one thing')

export const RecipePage = z.strictObject({
  domain: z.string().min(1).max(120),
  /** `*` for a part that differs each time. */
  path: z.string().max(200).startsWith('/'),
  controls: z.array(RecipeControl).max(80),
  /** A fingerprint of everything the form says. Null: a button or link outside any form. */
  words: Mark.nullable(),
  steps: z.array(RecipeStep).max(80),
  press: z.strictObject({ kind: z.enum(['button', 'link']), label: Label.min(1), maybe: z.boolean() }).nullable(),
}).refine((p) => p.steps.every((s) => s.field < p.controls.length), 'a step names a field that is not there')

export const FormRecipe = z.strictObject({
  version: z.literal(1),
  /** Who the form was told is asking. Its choices are true for the same one only. */
  asker: z.enum(['person', 'self', 'agent', 'parent', 'representative']),
  pages: z.array(RecipePage).min(1).max(8),
  /** The line that confirmed it, with `*` for what differs each time. */
  success: z.string().min(8).max(300),
})
export type FormRecipe = z.infer<typeof FormRecipe>

export const KnownRecipe = z.strictObject({ id: z.string().max(80), recipe: FormRecipe })
export type KnownRecipe = z.infer<typeof KnownRecipe>

/**
 * What became of a recipe that was sent along. `stopped`: something was not as it was, and the model went on from there. `no_fit`: the
 * first page is not the one it knows. `not_for_this`: somebody else asks, or there is no value for a field. `in_the_way`: a human check
 * or a refusal. `broke`: our side.
 */
export const RecipeRun = z.object({
  id: z.string().max(80),
  end: z.enum(['worked', 'stopped', 'no_fit', 'not_for_this', 'in_the_way', 'broke']),
  why: z.string().max(40).nullable().optional(),
  page: z.number().int().nullable().optional(),
})
export type RecipeRun = z.infer<typeof RecipeRun>

/** The `model` of a run that code did by itself. */
export const RECIPE_MODEL = 'recipe'

/** A recipe as staff see it. */
export interface PlaybookRecipe {
  id: string
  subject: string
  address: string
  provider: string
  asker: FormRecipe['asker']
  status: 'live' | 'retired'
  /** Why it is retired. */
  ended: 'failed' | 'declined' | 'replaced' | null
  /** Forms it sent, the first one by a model. */
  proven: number
  /** Tries in a row that it did not get through. */
  failed: number
  why: string | null
  learnedAt: number
  provenAt: number
  says: string
}

const words = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()

/** What a recipe does, in a sentence or two. */
export function recipeSays(r: FormRecipe): string {
  const forms = r.pages.filter((p) => p.words !== null)
  const filled = [...new Set(forms.flatMap((p) => p.steps.flatMap((s) => (s.value ? [words(s.value)] : []))))]
  const chosen = forms.flatMap((p) => p.steps.flatMap((s) => (s.pick ? [s.pick] : s.tick ? [p.controls[s.field]!.label] : [])))
  const press = r.pages.at(-1)!.press?.label
  return [`Fills in ${filled.join(', ')}.`, chosen.length ? `Chooses ${chosen.map((c) => `"${c}"`).join(', ')}.` : '', press ? `Presses "${press}".` : '', `Then the page says "${r.success}".`].filter(Boolean).join(' ')
}
