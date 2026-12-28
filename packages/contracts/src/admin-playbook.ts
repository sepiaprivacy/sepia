// The playbook in the admin panel (docs/admin.md "Playbook"): what is known about companies, what is weak, and what waits for
// the owner. About companies only: cases stand here as counts.

import { PLAYBOOK_KINDS, WAITS_FOR_STAFF } from '@sepia/core'
import { z } from 'zod'
import type { PlaybookApproach } from './playbook-approach.ts'
import type { PlaybookRecipe } from './form-recipe.ts'
import type { PlaybookChange, PlaybookEntry, PlaybookFact, PlaybookGlance } from './playbook.ts'

/** A proposal that counts only once the owner says so. Any other one counts by itself as soon as a second customer's case shows it. */
export const waitsForOwner = (f: Pick<PlaybookFact, 'kind' | 'standing' | 'customers'>): boolean => f.standing === 'proposed' && (WAITS_FOR_STAFF.has(f.kind) || f.customers === 0)

export interface AdminPlaybook {
  /** PLAYBOOK. Off: everything below is empty. */
  on: boolean
  /** PLAYBOOK_LEARN: customers' cases add to it. */
  learning: boolean
  /** Every company of the register and the catalog, by name. */
  companies: PlaybookGlance[]
  /** Mailboxes first, then the oldest, a hundred at most. `waitingTotal`: all of them. */
  waiting: (PlaybookFact & { name: string })[]
  waitingTotal: number
  /** What the strategist proposed, on trial or in use. */
  approaches: (PlaybookApproach & { name: string })[]
  /** Forms that code sends by itself. */
  forms: number
  /** Facts that are old and should be read again, oldest first, a hundred at most. */
  old: Pick<PlaybookFact, 'id' | 'subject' | 'kind' | 'value' | 'page' | 'lastSeenAt'>[]
}

export interface AdminPlaybookCompany {
  /** `broker:<id>` or `ps:<id>`. */
  key: string
  name: string
  learning: boolean
  /** With every standing: also what waits, is doubted or was given up. */
  entry: PlaybookEntry
  /** Every approach so far, newest first. */
  approaches: PlaybookApproach[]
  recipes: PlaybookRecipe[]
  /** Newest first. `who` is a member of staff. */
  history: PlaybookChange[]
  /** The same company in its other role: the site we search, or the broker we write to. */
  related: { key: string; name: string } | null
  /** It has a page under Sites. */
  site: boolean
}

export const AdminPlaybookTellInput = z.strictObject({
  facts: z.array(z.strictObject({ kind: z.enum(PLAYBOOK_KINDS), value: z.record(z.string(), z.unknown()) })).min(1).max(5),
  /** Needed for a mailbox: every new letter to this company goes there. */
  confirm: z.literal(true).optional(),
})
export type AdminPlaybookTellInput = z.infer<typeof AdminPlaybookTellInput>

export interface AdminPlaybookTold {
  company: AdminPlaybookCompany
  /** Those the gate did not take, by their place in the input, with a sentence that says why. The others are written down. */
  refused: { index: number; say: string }[]
}

export const AdminPlaybookDecideInput = z.strictObject({
  /** Of a fact, an approach or the learned steps of a form. */
  id: z.string().regex(/^pb[far]_[0-9a-zA-Z-]{1,60}$/),
  decision: z.enum(['approve', 'decline']),
  /** Needed to approve a mailbox. */
  confirm: z.literal(true).optional(),
})
export type AdminPlaybookDecideInput = z.infer<typeof AdminPlaybookDecideInput>
